/**
 * Pool compartido de conexiones de lectura del almacén de materialización (ADR 0045).
 *
 * Cada conexión de archivos entra a Postgres con su propio rol (`mixto_reader_*`, ADR 0064), así
 * que una conexión de la base abierta con un rol nunca se le entrega a otro: solo se reutiliza
 * para el mismo rol. Aun así, el total de
 * conexiones que este proceso tiene abiertas entre todos los roles queda acotado a
 * `maxConnections`:
 *
 * - Si el tope está lleno y hay conexiones en reposo, se cierra la que lleva más tiempo sin uso
 *   antes de abrir la nueva. Una conexión en uso nunca se desaloja.
 * - Si todas están en uso, el pedido espera su turno, con plazo y oyendo la cancelación. Al
 *   soltarse una conexión, pasa primero quien espera por el rol que menos conexiones tiene
 *   tomadas (y entre iguales, quien llegó antes): un rol con muchas consultas no deja a los
 *   demás al final de su propia fila.
 * - Cerrar una conexión tiene plazo: si el servidor no contesta, el socket se corta. Ningún
 *   pedido queda esperando un cierre que no llega.
 * - El lugar de una conexión que se cierra (por reposo, porque se cayó, porque su rol se
 *   retiró, porque la desalojaron o porque la soltaron con error) sigue tomado hasta que termina
 *   de cerrar: nadie abre otra en su lugar mientras la vieja todavía existe (lo de una soltada
 *   con una consulta en curso, abajo).
 * - Una conexión soltada con error (una lectura cancelada, una conexión perdida) puede tener algo
 *   corriendo en el servidor, que mientras corre no lee lo que la app le manda, tampoco el aviso
 *   de cierre. Antes de cerrarla, el pool le pide al servidor que lo corte, con el pedido de corte
 *   del protocolo de Postgres (ADR 0069). Ese pedido va solo a una conexión que se descarta:
 *   si llega tarde, no le cae a la consulta de nadie más.
 * - La conexión se cierra recién cuando el pedido de corte quedó entregado (quien lo recibe cierra
 *   ese socket al atenderlo), o cuando vence su plazo. El orden importa: un intermediario de
 *   conexiones reconoce el pedido por la conexión del cliente que lo manda, y si esa conexión ya
 *   se cerró lo tira sin avisar. Mientras tanto la conexión sigue con su lugar tomado y nadie más
 *   la usa.
 *
 * Con el pedido entregado y una consulta todavía en curso, la librería no manda el aviso de
 * cierre: corta el socket, y el lugar vuelve en seguida. El proceso del servidor se va cuando
 * atiende el corte, en milisegundos; por ese rato el servidor puede tener, por cada conexión que
 * se está cortando, una de lectura más que el tope. Si el pedido no llega, lo que corría termina,
 * a más tardar, con el plazo de la consulta (ADR 0033), y ese rato dura lo mismo: con varios
 * pedidos perdidos seguidos, son otras tantas conexiones de más.
 */
import { Socket } from "node:net";
import { SourceError } from "@mixto/connectors";
import { AppError, type Logger } from "@mixto/core";
import { Client, type ClientConfig } from "pg";

const DEFAULT_IDLE_TIMEOUT_MS = 10_000;
const DEFAULT_CLOSE_TIMEOUT_MS = 2_000;
const DEFAULT_CANCEL_TIMEOUT_MS = 5_000;
/** El código del pedido de corte en el protocolo de Postgres. */
const CANCEL_REQUEST_CODE = 80_877_102;

/**
 * El pedido de corte del protocolo de Postgres: su largo, su código, el proceso del servidor y la
 * clave que el servidor le dio a esa conexión al abrirla. No abre una sesión: no pide clave de
 * rol ni ocupa un lugar del servidor, y el servidor lo atiende aunque esté lleno.
 */
function cancelRequest(processId: number, secretKey: number): Buffer {
  const packet = Buffer.alloc(16);
  packet.writeInt32BE(16, 0);
  packet.writeInt32BE(CANCEL_REQUEST_CODE, 4);
  packet.writeInt32BE(processId, 8);
  packet.writeInt32BE(secretKey, 12);
  return packet;
}

/** Un entero de 32 bits con signo, como los que da el servidor al abrir la conexión. */
function int32Of(value: unknown): number | undefined {
  return typeof value === "number" && (value | 0) === value ? value : undefined;
}

export interface ReaderPoolOptions {
  readonly baseConfig: ClientConfig;
  readonly passwordOf: (role: string) => string;
  /** Conexiones abiertas como máximo entre todos los roles. */
  readonly maxConnections: number;
  /**
   * Conexiones que puede tener tomadas un solo espacio (todos sus roles juntos), como máximo
   * (tarea 24, ADR 0114). Sin valor, las del tope entero: ningún espacio queda limitado. Un espacio
   * que llegó a su tope espera aunque haya conexiones libres, y quien sigue en la fila es siempre
   * de un espacio que no lo alcanzó: ningún espacio ocupa todas las conexiones de lectura.
   */
  readonly maxPerSpace?: number;
  /** Cuánto se espera por un lugar, y cuánto por abrir la conexión una vez que lo hay. */
  readonly connectTimeoutMs: number;
  /** Cuánto dura abierta una conexión sin uso. */
  readonly idleTimeoutMs?: number;
  /** Cuánto se espera a que una conexión termine de cerrar antes de cortar su socket. */
  readonly closeTimeoutMs?: number;
  /**
   * Cuánto se espera, a lo más, a entregar el pedido de corte de una conexión soltada con error.
   * Ese rato la conexión sigue abierta y con su lugar tomado.
   */
  readonly cancelTimeoutMs?: number;
  readonly applicationName: string;
  readonly logger: Logger;
}

export interface AcquiredReaderClient {
  readonly client: Client;
  /** Devuelve la conexión, una sola vez. Con un error, se cierra en vez de guardarse. */
  release(error?: Error): void;
}

export interface ReaderPool {
  /**
   * Toma una conexión del rol. `space` es el espacio al que pertenece el rol, para su tope; sin él,
   * el rol es su propio espacio. Un rol siempre se pide con el mismo espacio.
   */
  acquire(role: string, signal?: AbortSignal, space?: string): Promise<AcquiredReaderClient>;
  /**
   * Retira las conexiones de un rol: las que están en reposo se cierran ya, y las que están en
   * uso se cierran cuando las suelten, en vez de volver al pool.
   */
  evictRole(role: string): Promise<void>;
  /** Cierra todo. Termina cuando la última conexión en uso se soltó y cerró. */
  close(): Promise<void>;
}

type ClientState = "connecting" | "active" | "idle" | "closed";

interface ManagedClient {
  readonly role: string;
  /** El espacio del rol, para su tope. */
  readonly space: string;
  readonly client: Client;
  /** El socket de la conexión, para poder cortarlo si el cierre no termina. */
  readonly socket: Socket;
  state: ClientState;
  /** Su rol se retiró: al soltarla se cierra. */
  retired: boolean;
  closing?: Promise<void>;
}

interface IdleEntry {
  readonly managed: ManagedClient;
  readonly timer: ReturnType<typeof setTimeout>;
}

type WaitGrant =
  | { readonly kind: "reused"; readonly managed: ManagedClient }
  | { readonly kind: "slot"; readonly waitForClose?: Promise<void> };

interface Waiter {
  readonly role: string;
  readonly space: string;
  readonly resolve: (grant: WaitGrant) => void;
  readonly reject: (error: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly detachAbort: () => void;
}

function closedError(): AppError {
  return new AppError("internal", "The materialization store is closed");
}

/**
 * Se llenó el tope y nadie soltó una conexión a tiempo. Sale como `unavailable`, la clase que a
 * la persona le dice "inténtalo más tarde": la consulta no hizo nada mal. El mensaje es propio,
 * para que quien opera lo distinga de una base caída.
 */
function noFreeConnection(): SourceError {
  return new SourceError("unavailable", "The store has no free connections", {
    sourceMessage: "timeout exceeded when waiting for a reader connection",
  });
}

/** Espera algo sin dejar de oír la cancelación. Lo que llegue después queda para quien llama. */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  signal.throwIfAborted();
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  aborted.catch(() => {});
  try {
    return await Promise.race([work, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export function createReaderPool(options: ReaderPoolOptions): ReaderPool {
  const { baseConfig, passwordOf, connectTimeoutMs, applicationName, logger } = options;
  const maxConnections = Math.max(1, Math.floor(options.maxConnections));
  const maxPerSpace = Math.min(
    maxConnections,
    Math.max(1, Math.floor(options.maxPerSpace ?? maxConnections)),
  );
  const idleTimeoutMs = Math.max(1, Math.floor(options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS));
  const closeTimeoutMs = Math.max(
    1,
    Math.floor(options.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS),
  );
  const cancelTimeoutMs = Math.max(
    1,
    Math.floor(options.cancelTimeoutMs ?? DEFAULT_CANCEL_TIMEOUT_MS),
  );

  let closed = false;
  /** Los lugares tomados por quien pide o usa una conexión, por rol. */
  const held = new Map<string, number>();
  /** Lo mismo, por espacio. */
  const heldBySpace = new Map<string, number>();
  let heldTotal = 0;
  /** Las conexiones en reposo, de la que lleva más tiempo sin uso a la más reciente. */
  const idle: IdleEntry[] = [];
  const waiters: Waiter[] = [];
  /** Los lugares de las conexiones que están cerrando y todavía no terminan. */
  let closingSlots = 0;
  /** Todas las conexiones que no terminaron de cerrar. */
  const clients = new Set<ManagedClient>();
  const whenEmpty: (() => void)[] = [];

  const takeSlot = (role: string, space: string): void => {
    heldTotal += 1;
    held.set(role, (held.get(role) ?? 0) + 1);
    heldBySpace.set(space, (heldBySpace.get(space) ?? 0) + 1);
  };

  const giveSlot = (role: string, space: string): void => {
    heldTotal -= 1;
    const left = (held.get(role) ?? 1) - 1;
    if (left > 0) held.set(role, left);
    else held.delete(role);
    const spaceLeft = (heldBySpace.get(space) ?? 1) - 1;
    if (spaceLeft > 0) heldBySpace.set(space, spaceLeft);
    else heldBySpace.delete(space);
  };

  /** Si el espacio todavía puede tomar otra conexión. */
  const underSpaceCap = (space: string): boolean => (heldBySpace.get(space) ?? 0) < maxPerSpace;

  const freeSlots = (): number => maxConnections - heldTotal - idle.length - closingSlots;

  const notifyIfEmpty = (): void => {
    if (clients.size > 0) return;
    for (const resolve of whenEmpty.splice(0)) resolve();
  };

  /** Cierra una conexión. Siempre termina: pasado el plazo, corta el socket. */
  const endClient = (managed: ManagedClient): Promise<void> => {
    if (managed.closing) return managed.closing;
    managed.state = "closed";
    managed.closing = new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        clients.delete(managed);
        notifyIfEmpty();
        resolve();
      };
      const timer = setTimeout(() => {
        managed.socket.destroy();
        done();
      }, closeTimeoutMs);
      timer.unref();
      managed.client.end().then(done, done);
    });
    return managed.closing;
  };

  const removeIdle = (managed: ManagedClient): boolean => {
    const index = idle.findIndex((entry) => entry.managed === managed);
    if (index === -1) return false;
    const [entry] = idle.splice(index, 1);
    if (entry) clearTimeout(entry.timer);
    return true;
  };

  const takeIdleForRole = (role: string): ManagedClient | undefined => {
    for (let i = idle.length - 1; i >= 0; i -= 1) {
      const entry = idle[i];
      if (entry && entry.managed.role === role) {
        idle.splice(i, 1);
        clearTimeout(entry.timer);
        return entry.managed;
      }
    }
    return undefined;
  };

  /**
   * Quien sigue: entre los que esperan por un espacio que no llegó a su tope, el del espacio con
   * menos lugares tomados; a igual, el del rol con menos; a igual, el primero. Un espacio en su
   * tope no tiene turno, aunque haya lugares libres: así no se queda con todos.
   */
  const takeNextWaiter = (): Waiter | undefined => {
    let best = -1;
    let fewestSpace = Number.POSITIVE_INFINITY;
    let fewestRole = Number.POSITIVE_INFINITY;
    for (const [index, waiter] of waiters.entries()) {
      if (!underSpaceCap(waiter.space)) continue;
      const bySpace = heldBySpace.get(waiter.space) ?? 0;
      const byRole = held.get(waiter.role) ?? 0;
      if (bySpace < fewestSpace || (bySpace === fewestSpace && byRole < fewestRole)) {
        best = index;
        fewestSpace = bySpace;
        fewestRole = byRole;
      }
    }
    if (best === -1) return undefined;
    const [waiter] = waiters.splice(best, 1);
    if (!waiter) return undefined;
    clearTimeout(waiter.timer);
    waiter.detachAbort();
    return waiter;
  };

  /** Reparte los lugares libres entre quienes esperan. */
  const drainWaiters = (): void => {
    while (!closed && waiters.length > 0 && freeSlots() > 0) {
      const waiter = takeNextWaiter();
      if (!waiter) break;
      takeSlot(waiter.role, waiter.space);
      waiter.resolve({ kind: "slot" });
    }
  };

  /**
   * Le pide al servidor que corte lo que esté corriendo en una conexión que se descarta. Va por
   * una conexión aparte, con el número de proceso y la clave que el servidor le dio a esa
   * conexión: es lo que hace un cliente de Postgres al cancelar.
   *
   * Termina cuando el pedido quedó entregado: el servidor no contesta nada, pero cierra ese socket
   * cuando ya lo atendió, y un intermediario de conexiones, cuando ya lo pasó. Por eso se manda y
   * se espera ese cierre, sin cerrar antes de este lado. También termina si no se puede entregar o
   * si vence el plazo: queda en el registro y lo que corría termina con su plazo. Nunca falla.
   */
  const cut = (managed: ManagedClient): Promise<void> =>
    new Promise<void>((resolve) => {
      const processId = int32Of(Reflect.get(managed.client, "processID"));
      const secretKey = int32Of(Reflect.get(managed.client, "secretKey"));
      if (processId === undefined || secretKey === undefined) {
        resolve();
        return;
      }
      const socket = new Socket();
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        resolve();
      };
      const fail = (sourceMessage: string): void => {
        if (settled) return;
        logger.warn("materialization.reader_cancel_failed", { role: managed.role, sourceMessage });
        finish();
      };
      const timer = setTimeout(
        () => fail("the cancel request was not delivered in time"),
        cancelTimeoutMs,
      );
      timer.unref();
      socket.on("error", (error: Error) => fail(error.message));
      socket.once("close", finish);
      socket.once("connect", () => socket.write(cancelRequest(processId, secretKey)));
      try {
        const { host, port } = managed.client;
        // Igual que abre la conexión la librería: una dirección que empieza con `/` es la carpeta
        // del archivo de conexión local del servidor.
        if (host.startsWith("/")) socket.connect(`${host}/.s.PGSQL.${port}`);
        else socket.connect(port, host);
      } catch (error) {
        fail(error instanceof Error ? error.message : "the cancel request could not be sent");
      }
    });

  /**
   * Cierra una conexión que ya no tiene dueño y guarda su lugar hasta que termina de cerrar. Así
   * ni un pedido nuevo ni uno que espera abre otra mientras esta todavía existe. Como cerrar tiene
   * plazo, el lugar siempre vuelve.
   */
  const closeKeepingSlot = (managed: ManagedClient, before?: Promise<void>): Promise<void> => {
    closingSlots += 1;
    // `before` es el pedido de corte de una conexión soltada con error: se cierra cuando quedó
    // entregado. Tiene plazo y nunca falla, así que el cierre siempre llega.
    const closing =
      before === undefined ? endClient(managed) : before.then(() => endClient(managed));
    return closing.then(() => {
      closingSlots -= 1;
      drainWaiters();
    });
  };

  const parkIdle = (managed: ManagedClient): void => {
    managed.state = "idle";
    const timer = setTimeout(() => {
      if (!removeIdle(managed)) return;
      void closeKeepingSlot(managed);
    }, idleTimeoutMs);
    timer.unref();
    idle.push({ managed, timer });
  };

  const wrap = (managed: ManagedClient): AcquiredReaderClient => {
    managed.state = "active";
    let released = false;
    return {
      client: managed.client,
      release(error?: Error): void {
        if (released) return;
        released = true;
        giveSlot(managed.role, managed.space);

        if (error !== undefined) {
          // Soltada por error o cancelación, lo que corría puede seguir en el servidor: se le pide
          // que lo corte y, con el pedido ya entregado, se cierra. El lugar espera a que termine de
          // cerrar, como cualquier otra. El pedido y el cierre tienen plazo, así que el lugar
          // siempre vuelve.
          void closeKeepingSlot(managed, cut(managed));
          return;
        }
        const usable = !closed && !managed.retired && managed.state === "active";
        if (!usable) {
          // Sin error pero sin vuelta al pool (su rol se retiró, o el pool cerró): el lugar
          // espera a que termine de cerrar.
          void closeKeepingSlot(managed);
          return;
        }

        const waiter = takeNextWaiter();
        if (!waiter) {
          parkIdle(managed);
          return;
        }
        takeSlot(waiter.role, waiter.space);
        if (waiter.role === managed.role) {
          waiter.resolve({ kind: "reused", managed });
          return;
        }
        // Quien sigue es de otro rol: esta conexión no le sirve. Se cierra y abre la suya.
        waiter.resolve({ kind: "slot", waitForClose: endClient(managed) });
      },
    };
  };

  const newClient = (role: string, space: string): ManagedClient => {
    const socket = new Socket();
    const client = new Client({
      ...baseConfig,
      user: role,
      password: passwordOf(role),
      connectionTimeoutMillis: connectTimeoutMs,
      application_name: applicationName,
      stream: () => socket,
    });
    const managed: ManagedClient = {
      role,
      space,
      client,
      socket,
      state: "connecting",
      retired: false,
    };
    clients.add(managed);
    // Una conexión en reposo que se cae no debe tumbar el proceso: se saca y otra ocupa su lugar.
    client.on("error", (error: Error) => {
      if (!removeIdle(managed)) return;
      void closeKeepingSlot(managed);
      logger.warn("materialization.reader_pool_error", { role, sourceMessage: error.message });
    });
    return managed;
  };

  /**
   * Abre una conexión para quien ya tiene su lugar tomado. Si falla o se cancela, devuelve el
   * lugar. `before` es el cierre de la conexión que dejó ese lugar: se espera para no pasar del
   * tope ni un momento, pero con la cancelación a la vista.
   */
  const openWithSlot = async (
    role: string,
    space: string,
    signal: AbortSignal | undefined,
    before?: Promise<void>,
  ): Promise<AcquiredReaderClient> => {
    const returnSlot = (): void => {
      giveSlot(role, space);
      drainWaiters();
    };
    if (before) {
      try {
        await untilAborted(before, signal);
      } catch (error) {
        // El lugar vuelve cuando la conexión anterior terminó de cerrar, no antes.
        void before.then(returnSlot);
        throw error;
      }
    }
    let managed: ManagedClient | undefined;
    try {
      if (closed) throw closedError();
      signal?.throwIfAborted();
      managed = newClient(role, space);
      await untilAborted(managed.client.connect(), signal);
      if (closed) throw closedError();
    } catch (error) {
      if (managed) {
        // Lo que alcanzó a abrirse se cierra, y el lugar vuelve cuando termina de cerrar.
        giveSlot(role, space);
        void closeKeepingSlot(managed);
      } else {
        returnSlot();
      }
      throw error;
    }
    return wrap(managed);
  };

  const waitForSlot = (
    role: string,
    space: string,
    signal: AbortSignal | undefined,
  ): Promise<WaitGrant> =>
    new Promise<WaitGrant>((resolve, reject) => {
      const removeSelf = (): boolean => {
        const index = waiters.indexOf(waiter);
        if (index === -1) return false;
        waiters.splice(index, 1);
        return true;
      };
      const onAbort = (): void => {
        if (!removeSelf()) return;
        clearTimeout(timer);
        reject(signal?.reason);
      };
      const detachAbort = (): void => {
        signal?.removeEventListener("abort", onAbort);
      };
      const timer = setTimeout(() => {
        if (!removeSelf()) return;
        detachAbort();
        reject(noFreeConnection());
      }, connectTimeoutMs);
      timer.unref();
      signal?.addEventListener("abort", onAbort, { once: true });

      const waiter: Waiter = { role, space, resolve, reject, timer, detachAbort };
      waiters.push(waiter);
    });

  return {
    async acquire(
      role: string,
      signal?: AbortSignal,
      space: string = role,
    ): Promise<AcquiredReaderClient> {
      if (closed) throw closedError();
      signal?.throwIfAborted();

      // Un espacio que ya tiene todas las conexiones que le tocan espera su turno aunque haya
      // lugares libres o conexiones en reposo: ni reutiliza una ni abre otra.
      if (underSpaceCap(space)) {
        const reused = takeIdleForRole(role);
        if (reused) {
          takeSlot(role, space);
          return wrap(reused);
        }

        if (freeSlots() > 0) {
          takeSlot(role, space);
          return openWithSlot(role, space, signal);
        }

        // Tope lleno: sale la conexión en reposo que lleva más tiempo sin uso, de otro rol.
        const evicted = idle.shift();
        if (evicted) {
          clearTimeout(evicted.timer);
          takeSlot(role, space);
          return openWithSlot(role, space, signal, endClient(evicted.managed));
        }
      }

      const grant = await waitForSlot(role, space, signal);
      if (grant.kind === "reused") {
        const handle = wrap(grant.managed);
        if (closed) {
          handle.release();
          throw closedError();
        }
        if (signal?.aborted) {
          handle.release();
          throw signal.reason;
        }
        return handle;
      }
      return openWithSlot(role, space, signal, grant.waitForClose);
    },

    async evictRole(role: string): Promise<void> {
      const closing: Promise<void>[] = [];
      for (const managed of [...clients]) {
        if (managed.role !== role) continue;
        if (removeIdle(managed)) closing.push(closeKeepingSlot(managed));
        else managed.retired = true;
      }
      await Promise.all(closing);
    },

    async close(): Promise<void> {
      closed = true;
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.detachAbort();
        waiter.reject(closedError());
      }
      for (const entry of idle.splice(0)) {
        clearTimeout(entry.timer);
        void endClient(entry.managed);
      }
      await new Promise<void>((resolve) => {
        whenEmpty.push(resolve);
        notifyIfEmpty();
      });
    },
  };
}
