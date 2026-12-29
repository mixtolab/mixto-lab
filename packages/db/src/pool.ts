/**
 * El pool de la base con plazos (ADR 0088), y el corte que llega al servidor (ADR 0134).
 *
 * - **Pedir una conexión tiene plazo** (`connectTimeoutMs`): tomar una libre o abrir una nueva. Con
 *   el pool lleno, pasado el plazo falla con un error, en vez de esperar para siempre.
 * - **Cada sentencia tiene plazo.** Al vencer, quien la pidió recibe su error en ese momento, y la
 *   conexión **se retira**: nunca vuelve al pool. Lo que se pida después por esa conexión (el
 *   `rollback` de una transacción, por ejemplo) falla con el mismo error, sin llegar a la base.
 * - **El retiro le pide al servidor que corte la sentencia** (ADR 0134): con el pedido de corte
 *   del protocolo, por un socket aparte, entregado antes de cerrar la conexión y con su propio plazo
 *   (`cancelTimeoutMs`). Después se despide con el aviso de cierre y espera a que el servidor cierre
 *   su lado, también con plazo (`closeTimeoutMs`). Nada de eso puede fallar hacia quien llama.
 * - **El lugar de una conexión que se retira sigue tomado hasta que el servidor la soltó.** Así el
 *   servidor nunca tiene más conexiones de este pool que el tope, salvo que venza uno de los dos
 *   plazos del retiro (ver el ADR 0134).
 * - **Una conexión con plazo le pasa a `pg` una sentencia a la vez**, y recién cuando `pg` puede
 *   mandarla: `pg` nunca guarda una en su propia fila. Las demás esperan aquí, y si la conexión
 *   vence fallan sin llegar a la base: después del corte no sale nada más por ella.
 * - **La sesión de cada conexión le dice al servidor que suelte a un cliente que se fue**
 *   (`idle_in_transaction_session_timeout` y `tcp_keepalives_*`), para cuando el pedido de corte
 *   no llega (ADR 0134).
 * - **Cada conexión manda señales de vida** (`keepAlive`): una cuya red murió sin aviso termina con
 *   error cuando el sistema la da por muerta, también mientras corre algo largo.
 *
 * El plazo de una sentencia depende de quién la pide. Lo corto (lo que pide una petición) usa
 * `queryTimeoutMs`. Lo largo (el almacén, los trabajos de la cola) corre dentro de
 * `withQueryDeadline("long", …)` y usa `longQueryTimeoutMs`. Las migraciones corren sin plazo de
 * sentencia (`"none"`): su turno espera sin plazo a propósito (ADR 0054).
 *
 * Por qué no el `query_timeout` de `pg`: al vencer, falla la consulta pero deja la conexión como
 * estaba, con la consulta todavía en vuelo. Si es la de una transacción, el `rollback` queda detrás
 * de ella y también vence; la conexión vuelve al pool con la transacción abierta, y el `commit` de
 * quien la toma después confirma también lo que la primera dio por fallido (reproducido, ADR 0088).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { Socket } from "node:net";
import { AppError } from "@mixto/core";
import { Client, type ClientConfig, DatabaseError, Pool, type PoolConfig } from "pg";

/** Qué plazo lleva cada sentencia: el de lo corto, el de lo largo, o ninguno. */
export type QueryDeadline = "short" | "long" | "none";

export interface PoolTimeouts {
  /** Cuánto se espera por una conexión, en milisegundos. Sin él, sin plazo. */
  readonly connectTimeoutMs?: number | undefined;
  /** El plazo de cada sentencia de lo corto, en milisegundos. Sin él, sin plazo. */
  readonly queryTimeoutMs?: number | undefined;
  /** El plazo de cada sentencia de lo largo, en milisegundos. Sin él, sin plazo. */
  readonly longQueryTimeoutMs?: number | undefined;
  /** Cuánto sin tráfico antes del primer aviso de vida, en milisegundos. Sin él, el del sistema. */
  readonly keepAliveInitialDelayMs?: number | undefined;
  /**
   * Cuánto se espera, a lo más, a entregar el pedido de corte de una sentencia vencida. Ese rato la
   * conexión guarda su lugar. Sin él, `DEFAULT_CANCEL_TIMEOUT_MS`.
   */
  readonly cancelTimeoutMs?: number | undefined;
  /**
   * Cuánto se espera, a lo más, a que el servidor suelte una conexión vencida, después del pedido de
   * corte. Pasado el plazo, se corta el socket. Sin él, `DEFAULT_CLOSE_TIMEOUT_MS`.
   */
  readonly closeTimeoutMs?: number | undefined;
  /**
   * El `idle_in_transaction_session_timeout` de la sesión de cada conexión. Sin él,
   * `DEFAULT_IDLE_IN_TRANSACTION_TIMEOUT_MS`.
   */
  readonly idleInTransactionTimeoutMs?: number | undefined;
}

export interface TimedPoolOptions extends PoolTimeouts {
  /**
   * Qué hacer cuando el corte no llegó al servidor: el pedido no se pudo entregar, o se dio por
   * entregado y el servidor no soltó la conexión dentro del plazo del cierre. En los dos casos, lo
   * que corría puede seguir en el servidor. Por defecto, nada.
   */
  readonly onCancelFailed?: ((sourceMessage: string) => void) | undefined;
}

/** El motivo del error de una sentencia que no respondió dentro de su plazo. */
export const STATEMENT_TIMEOUT_REASON = "database_statement_timeout";

/** Lo que se espera, a lo más, a entregar un pedido de corte (como el pool de lectura, ADR 0069). */
export const DEFAULT_CANCEL_TIMEOUT_MS = 5_000;
/** Lo que se espera, a lo más, a que el servidor suelte una conexión vencida (ADR 0134). */
export const DEFAULT_CLOSE_TIMEOUT_MS = 2_000;
/** Cuánto puede quedar quieta una transacción antes de que el servidor la corte (ADR 0134). */
export const DEFAULT_IDLE_IN_TRANSACTION_TIMEOUT_MS = 60_000;

/**
 * Las señales de vida del servidor hacia la app, en segundos: la primera a los 30 s sin tráfico,
 * después cada 10 s, y a los 3 avisos sin respuesta da al cliente por muerto. Son las mismas que
 * pone la transacción de migrar (ADR 0054).
 */
const SERVER_KEEPALIVES: readonly (readonly [string, string])[] = [
  ["tcp_keepalives_idle", "30"],
  ["tcp_keepalives_interval", "10"],
  ["tcp_keepalives_count", "3"],
];

/** Un ajuste que esta base no admite (por la plataforma o la versión): se sigue sin él. */
const SETTING_NOT_SUPPORTED = new Set(["22023", "42704"]);

/** El código del pedido de corte en el protocolo de Postgres. */
const CANCEL_REQUEST_CODE = 80_877_102;

/** El mayor plazo que admite un reloj de Node: un número mayor se toma como 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * El alcance va en el objeto global, con una llave de `Symbol.for`: la app corre este módulo más
 * de una vez en el mismo proceso (ver `AppError`), y quien abre el alcance (un trabajo, el almacén)
 * puede tener otra copia que la del pool. Con dos alcances distintos, el pool no vería el que se
 * abrió y lo largo caería al plazo de lo corto.
 */
const SCOPE_KEY = Symbol.for("mixto.db.queryDeadline");

function deadlineScope(): AsyncLocalStorage<QueryDeadline> {
  const holder = globalThis as typeof globalThis & {
    [SCOPE_KEY]?: AsyncLocalStorage<QueryDeadline>;
  };
  const existing = holder[SCOPE_KEY];
  if (existing) return existing;
  const created = new AsyncLocalStorage<QueryDeadline>();
  holder[SCOPE_KEY] = created;
  return created;
}

/**
 * Corre `work` con otro plazo para cada sentencia que pida, directa o indirectamente, a un pool
 * de `createDatabase`. Lo de adentro hereda el alcance aunque pase por varias llamadas y esperas.
 * Un alcance de adentro manda sobre el de afuera. Fuera de todo alcance, el plazo es el corto.
 *
 * `work` se espera adentro del alcance: drizzle arma una consulta sin correrla hasta que alguien la
 * espera, y si la espera fuera quien llama, correría fuera del alcance, con el plazo corto.
 */
export function withQueryDeadline<T>(
  deadline: QueryDeadline,
  work: () => PromiseLike<T>,
): Promise<T> {
  return deadlineScope().run(deadline, async () => await work());
}

/** El plazo que llevaría una sentencia pedida aquí. */
export function currentQueryDeadline(): QueryDeadline {
  return deadlineScope().getStore() ?? "short";
}

function statementTimeout(limitMs: number): AppError {
  return new AppError("internal", "The database did not answer in time", {
    details: { reason: STATEMENT_TIMEOUT_REASON, limitMs },
  });
}

/**
 * Cierto si el error es el de una sentencia que venció su plazo, también envuelto: drizzle pone el
 * del controlador en `cause`.
 */
export function isStatementTimeout(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && typeof current === "object" && current !== null; depth++) {
    if (
      current instanceof AppError &&
      current.details.reason === STATEMENT_TIMEOUT_REASON &&
      typeof current.details.limitMs === "number"
    ) {
      return true;
    }
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}

function checkMs(name: string, value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_TIMER_MS) {
    throw new TypeError(
      `${name} must be a whole number of milliseconds between 1 and ${MAX_TIMER_MS}`,
    );
  }
  return value;
}

function sqlStateOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

/** Algo que se cumple una vez, desde afuera. */
function signal(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Lo que cada conexión de un pool sabe del pool que la abrió. */
interface ClientSettings {
  readonly cancelTimeoutMs: number;
  readonly closeTimeoutMs: number;
  readonly onCancelFailed: (sourceMessage: string) => void;
  /** Los ajustes de la sesión, por nombre, como texto. */
  readonly session: readonly (readonly [string, string])[];
}

/**
 * Una sentencia de una conexión con plazo: espera su turno, sale a la base, y termina cuando `pg`
 * contesta, cuando vence su plazo, o cuando vence la conexión.
 */
interface Turn {
  /** Le pasa la sentencia a `pg`. */
  start(): void;
  /** Termina para quien la pidió con este error, sin esperar a la base. */
  fail(error: AppError): void;
  /** Se cumple cuando `pg` contestó la sentencia, o cuando ya no la va a mandar. */
  readonly answered: Promise<void>;
}

type Answer = (error: unknown, result?: unknown) => void;

const LIMIT = Symbol("statementLimitMs");
const EXPIRED = Symbol("expired");
const RETIRED = Symbol("retired");
const CURRENT = Symbol("current");
const WAITING = Symbol("waiting");
const SETTINGS = Symbol("settings");

/**
 * Una conexión del pool. Lleva el plazo de quien la pidió, que el pool le pone al entregarla.
 *
 * Escucha siempre su aviso de error. Mientras está prestada el pool no lo escucha, y un aviso sin
 * nadie que lo reciba tumba el proceso: pasaba ya en main con una transacción de drizzle cuya
 * conexión se cortaba, y el `keepAlive` lo haría más frecuente. La falla llega igual a la sentencia
 * en curso, y la conexión, que ya no sirve, no vuelve al pool. El retiro también termina con ese
 * aviso: la conexión se cierra sin que `pg` lo haya pedido (ver `closeAfterCancel`).
 */
class TimedClient extends Client {
  [LIMIT]: number | null = null;
  [EXPIRED]: AppError | undefined = undefined;
  /** El retiro de una conexión vencida: se cumple cuando el servidor la soltó. Nunca falla. */
  [RETIRED]: Promise<void> | undefined = undefined;
  /** La sentencia que `pg` tiene en curso, si es de una conexión con plazo. */
  [CURRENT]: Turn | undefined = undefined;
  /** Las que esperan su turno, en orden. */
  readonly [WAITING]: Turn[] = [];
  readonly [SETTINGS]: ClientSettings;

  constructor(config: string | ClientConfig | undefined, settings: ClientSettings) {
    super(config);
    this[SETTINGS] = settings;
    this.on("error", () => {});
  }
}

/**
 * La clase de conexión de un pool: la de arriba, con lo que ese pool le dice a cada una.
 *
 * Su nombre no lleva "Pool": drizzle toma por pool todo lo que tenga eso en el nombre de su clase,
 * y en una transacción sobre una conexión suelta le pediría otra conexión (`connect`).
 */
function clientClassFor(settings: ClientSettings) {
  return class SettledClient extends TimedClient {
    constructor(config?: string | ClientConfig) {
      super(config, settings);
    }
  };
}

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

/**
 * Le pide al servidor que corte lo que corre en la conexión, por un socket aparte y con el número
 * de proceso y la clave que el servidor le dio al abrirla: es lo que hace un cliente de Postgres al
 * cancelar, y lo mismo que el pool de lectura del almacén (ADR 0069, punto 4).
 *
 * Termina cuando el pedido quedó entregado: el servidor no contesta nada, pero cierra ese socket
 * cuando ya lo atendió, y un intermediario de conexiones, cuando ya lo pasó. Por eso se manda y se
 * espera ese cierre, sin cerrar antes de este lado. También termina si no se puede entregar o si
 * vence su plazo: lo avisa y sigue. Nunca falla.
 *
 * `pg` guarda el proceso y la clave en `processID` y `secretKey`, que `@types/pg` no declara: se
 * leen con `Reflect.get` y se revisan.
 */
function deliverCancel(client: TimedClient): Promise<void> {
  const { cancelTimeoutMs, onCancelFailed } = client[SETTINGS];
  return new Promise<void>((resolve) => {
    const processId = int32Of(Reflect.get(client, "processID"));
    const secretKey = int32Of(Reflect.get(client, "secretKey"));
    if (processId === undefined || secretKey === undefined) {
      onCancelFailed("the connection has no cancel key");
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
      onCancelFailed(sourceMessage);
      finish();
    };
    const timer = setTimeout(
      () => fail("the cancel request was not delivered in time"),
      cancelTimeoutMs,
    );
    socket.on("error", (error: Error) => fail(error.message));
    socket.once("close", finish);
    socket.once("connect", () => socket.write(cancelRequest(processId, secretKey)));
    try {
      const { host, port } = client;
      // Igual que abre la conexión `pg`: una dirección que empieza con `/` es la carpeta del
      // archivo de conexión local del servidor.
      if (host.startsWith("/")) socket.connect(`${host}/.s.PGSQL.${port}`);
      else socket.connect(port, host);
    } catch (error) {
      fail(error instanceof Error ? error.message : "the cancel request could not be sent");
    }
  });
}

/**
 * Cierra una conexión vencida cuando ya se pidió el corte, y termina cuando el servidor la soltó.
 *
 * Espera a que la base conteste la sentencia que estaba en curso (con el error del corte, o con su
 * resultado si terminó antes), y entonces se despide con el aviso de cierre: `end` de `pg`, que sin
 * una sentencia en curso manda el aviso y espera a que el servidor cierre su lado. El servidor
 * cierra ese socket recién cuando su proceso ya se fue (medido, ADR 0134): ese cierre es el que dice
 * que el lugar ya no está tomado en el servidor.
 *
 * Si nada de eso pasa dentro de `closeTimeoutMs` (el pedido no llegó y la sentencia sigue, o la red
 * no contesta), se corta el socket y se avisa: lo que corría puede seguir en el servidor. El aviso
 * va aquí, y no solo al entregar el pedido, porque el protocolo no confirma la entrega: un
 * intermediario que cierra el socket del pedido sin pasarlo se ve igual que uno que lo pasó. Lo que
 * sí se sabe es si el servidor soltó la conexión. Termina siempre.
 */
function closeAfterCancel(client: TimedClient, inFlight: Promise<void>): Promise<void> {
  const stream = client.connection.stream;
  return new Promise<void>((resolve) => {
    if (stream.destroyed) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      client[SETTINGS].onCancelFailed("the server did not release the connection in time");
      stream.destroy();
    }, client[SETTINGS].closeTimeoutMs);
    stream.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
    void inFlight.then(() => Reflect.apply(Client.prototype.end, client, []));
  });
}

/** Retira una conexión vencida: pide el corte, y con el pedido ya entregado la cierra. */
async function retire(client: TimedClient, inFlight: Promise<void>): Promise<void> {
  try {
    await deliverCancel(client);
    await closeAfterCancel(client, inFlight);
  } catch {
    // Ninguno de los dos falla; si algo inesperado lo hiciera, la conexión igual se cierra y su
    // lugar vuelve.
    client.connection.stream.destroy();
  }
}

/**
 * Vence la conexión: lo que espera su turno y lo que está en curso fallan con el mismo error, que
 * queda para lo que se le pida después, y empieza el retiro. Quien pidió la sentencia recibe el
 * error ahora, sin esperar el retiro.
 */
function expire(client: TimedClient, limitMs: number): AppError {
  const known = client[EXPIRED];
  if (known !== undefined) return known;
  const error = statementTimeout(limitMs);
  client[EXPIRED] = error;
  const current = client[CURRENT];
  const waiting = client[WAITING].splice(0);
  client[CURRENT] = undefined;
  client[RETIRED] = retire(client, current?.answered ?? Promise.resolve());
  current?.fail(error);
  for (const turn of waiting) turn.fail(error);
  return error;
}

/** La sentencia sale a la base si `pg` no tiene otra de esta conexión en curso; si no, espera. */
function enterTurn(client: TimedClient, turn: Turn): void {
  if (client[CURRENT] === undefined) {
    client[CURRENT] = turn;
    turn.start();
    return;
  }
  client[WAITING].push(turn);
}

/** La sentencia en curso terminó y `pg` puede mandar otra: sale la que sigue. */
function leaveTurn(client: TimedClient, turn: Turn): void {
  if (client[CURRENT] !== turn) return;
  const next = client[WAITING].shift();
  client[CURRENT] = next;
  next?.start();
}

/**
 * La base contestó la sentencia en curso con un error: la que sigue sale cuando `pg` puede mandarla.
 *
 * `pg` contesta el error de la base apenas llega, antes del aviso de que la base está lista para
 * otra sentencia. Lo que se le pida en ese rato no sale: `pg` lo guarda en su propia fila y lo manda
 * cuando llega el aviso. Si la conexión vence mientras tanto, esa sentencia saldría **detrás** del
 * corte, que es lo que la fila de este archivo existe para impedir (ADR 0134, punto 3, "Cambios de
 * la revisión"). Por eso la que sigue espera aquí, donde vencer la conexión la hace fallar sin
 * llegar a la base, hasta que `pg` avisa que no tiene nada en curso ni en su fila (`drain`: llegó
 * el aviso de la base) o que la conexión terminó (`end`): por una conexión terminada ya no sale
 * nada, y la que sigue falla al tiro.
 *
 * Si ninguno de los dos llega (la red se trabó justo ahí), las que esperan vencen a su plazo.
 */
function leaveWhenReady(client: TimedClient, turn: Turn): void {
  const leave = (): void => {
    client.off("drain", leave);
    client.off("end", leave);
    leaveTurn(client, turn);
  };
  client.once("drain", leave);
  client.once("end", leave);
}

/** Corre una sentencia con el plazo de la conexión, y contesta una vez por `done`. */
function runTimed(
  client: TimedClient,
  limitMs: number,
  config: unknown,
  values: unknown,
  done: Answer,
): void {
  let settled = false;
  const answered = signal();
  const finish: Answer = (error, result) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    done(error, result);
  };
  const turn: Turn = {
    answered: answered.promise,
    fail: (error) => finish(error),
    start: () => {
      const answer: Answer = (error, result) => {
        answered.resolve();
        // Un error de la base (`DatabaseError`) llega antes de su aviso de lista. Cualquier otra
        // respuesta deja a `pg` en condiciones de mandar la que sigue, o sin conexión.
        if (error instanceof DatabaseError) leaveWhenReady(client, turn);
        else leaveTurn(client, turn);
        finish(error, result);
      };
      try {
        Reflect.apply(
          Client.prototype.query,
          client,
          values === undefined ? [config, answer] : [config, values, answer],
        );
      } catch (error) {
        answer(error);
      }
    },
  };
  const timer = setTimeout(() => finish(expire(client, limitMs)), limitMs);
  enterTurn(client, turn);
}

/** Lo que `pg` recibe como sentencia que lleva la conexión entre varias idas y vueltas. */
function isSubmittable(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    "submit" in value &&
    typeof value.submit === "function"
  );
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}

/**
 * `query` con el plazo de la conexión. Recibe lo mismo que el de `pg`: con promesa o con la función
 * de vuelta, que es como lo llama `pool.query`.
 *
 * `pg` declara `query` (y `connect`, abajo) con muchas firmas. Reemplazarlos como método de la clase
 * obliga a repetirlas todas; se ponen en el prototipo con una sola función que reenvía lo que
 * recibe.
 */
function timedQuery(this: TimedClient, ...args: unknown[]): unknown {
  const [config, values, third] = args;
  const done =
    typeof third === "function" ? third : typeof values === "function" ? values : undefined;
  const expired = this[EXPIRED];
  if (expired !== undefined) {
    if (done) {
      process.nextTick(() => done(expired));
      return undefined;
    }
    return Promise.reject(expired);
  }
  const limitMs = this[LIMIT];
  if (limitMs === null) return Reflect.apply(Client.prototype.query, this, args);
  // Un cursor o un flujo de filas lleva la conexión entre varias idas y vueltas, y este plazo no
  // lo cubre. Nada de la app los usa en este pool: se rechazan en vez de quedar sin plazo.
  if (isSubmittable(config)) {
    throw new TypeError("Cursors and streams are not supported on a pool with deadlines");
  }
  const params = typeof values === "function" ? undefined : values;
  if (done) {
    runTimed(this, limitMs, config, params, (error, result) => done(error, result));
    return undefined;
  }
  return new Promise<unknown>((resolve, reject) => {
    runTimed(this, limitMs, config, params, (error, result) => {
      if (error === null || error === undefined) resolve(result);
      else reject(error);
    });
  });
}

Object.defineProperty(TimedClient.prototype, "query", {
  value: timedQuery,
  writable: true,
  configurable: true,
});

/** Una sentencia por `pg`, sin plazo: para preparar la sesión al abrir la conexión. */
function rawQuery(client: TimedClient, text: string, values: readonly string[]): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    Reflect.apply(Client.prototype.query, client, [
      text,
      values,
      (error: unknown) => {
        if (error === null || error === undefined) resolve();
        else reject(error);
      },
    ]);
  });
}

/**
 * Pone los ajustes de la sesión, para toda la vida de la conexión. Van con una sentencia después de
 * abrirla, y no como parámetros del arranque: un intermediario de conexiones rechaza los
 * parámetros de arranque que no conoce, y la app puede entrar por uno (`docs/installation.md`). Si
 * la base no admite alguno, se pone uno por uno y se sigue sin ese.
 */
async function prepareSession(client: TimedClient): Promise<void> {
  const settings = client[SETTINGS].session;
  if (settings.length === 0) return;
  const calls = settings.map(
    (_, index) => `set_config($${2 * index + 1}, $${2 * index + 2}, false)`,
  );
  try {
    await rawQuery(client, `select ${calls.join(", ")}`, settings.flat());
  } catch (error) {
    const state = sqlStateOf(error);
    if (state === undefined || !SETTING_NOT_SUPPORTED.has(state)) throw error;
    for (const [name, value] of settings) {
      try {
        await rawQuery(client, "select set_config($1, $2, false)", [name, value]);
      } catch (each) {
        const eachState = sqlStateOf(each);
        if (eachState === undefined || !SETTING_NOT_SUPPORTED.has(eachState)) throw each;
      }
    }
  }
}

/**
 * `connect` de la conexión: abre como `pg` y prepara la sesión antes de entregarla. Así lo cubre el
 * plazo de pedir una conexión, que `pg-pool` corre hasta que esto contesta. Si preparar falla, la
 * conexión se cierra aquí: `pg-pool` solo la saca de su lista.
 */
function connectWithSession(this: TimedClient, ...args: unknown[]): unknown {
  const opened = new Promise<void>((resolve, reject) => {
    Reflect.apply(Client.prototype.connect, this, [
      (error: unknown) => {
        if (error === null || error === undefined) resolve();
        else reject(error);
      },
    ]);
  }).then(() =>
    prepareSession(this).catch((error: unknown) => {
      // `end` y no cortar el socket: así `pg` sabe que el cierre es suyo y no lo avisa como una
      // caída, que `pg-pool` anotaría como error del pool.
      void Reflect.apply(Client.prototype.end, this, []);
      throw error;
    }),
  );
  const [callback] = args;
  if (typeof callback === "function") {
    opened.then(
      () => callback(null, this),
      (error: unknown) => callback(error),
    );
    return undefined;
  }
  return opened.then(() => this);
}

Object.defineProperty(TimedClient.prototype, "connect", {
  value: connectWithSession,
  writable: true,
  configurable: true,
});

const LIMITS = Symbol("limits");

/** El pool de `createDatabase`: entrega cada conexión con el plazo de quien la pide. */
export class TimedPool extends Pool {
  readonly [LIMITS]: Readonly<Record<QueryDeadline, number | null>>;

  constructor(config: PoolConfig, options: TimedPoolOptions = {}) {
    const connectTimeoutMs = checkMs("connectTimeoutMs", options.connectTimeoutMs);
    const keepAliveDelayMs = checkMs("keepAliveInitialDelayMs", options.keepAliveInitialDelayMs);
    const idleInTransactionMs =
      checkMs("idleInTransactionTimeoutMs", options.idleInTransactionTimeoutMs) ??
      DEFAULT_IDLE_IN_TRANSACTION_TIMEOUT_MS;
    const settings: ClientSettings = {
      cancelTimeoutMs:
        checkMs("cancelTimeoutMs", options.cancelTimeoutMs) ?? DEFAULT_CANCEL_TIMEOUT_MS,
      closeTimeoutMs: checkMs("closeTimeoutMs", options.closeTimeoutMs) ?? DEFAULT_CLOSE_TIMEOUT_MS,
      onCancelFailed: options.onCancelFailed ?? (() => {}),
      session: [
        ["idle_in_transaction_session_timeout", String(idleInTransactionMs)],
        ...SERVER_KEEPALIVES,
      ],
    };
    super({
      ...config,
      Client: clientClassFor(settings),
      keepAlive: true,
      // 0 deja el del sistema.
      keepAliveInitialDelayMillis: keepAliveDelayMs ?? 0,
      ...(connectTimeoutMs === undefined ? {} : { connectionTimeoutMillis: connectTimeoutMs }),
    });
    this[LIMITS] = {
      short: checkMs("queryTimeoutMs", options.queryTimeoutMs) ?? null,
      long: checkMs("longQueryTimeoutMs", options.longQueryTimeoutMs) ?? null,
      none: null,
    };
  }
}

/**
 * Hace que soltar una conexión vencida la devuelva al pool recién cuando terminó su retiro. Hasta
 * entonces `pg-pool` la sigue contando entre las suyas, y no abre otra en su lugar: el servidor no
 * pasa del tope. `pg-pool` le pone a la conexión su `release` en cada préstamo, así que se envuelve
 * en cada uno.
 *
 * Se suelta con el error del plazo aunque quien la suelte no pase ninguno (drizzle no pasa): así
 * `pg-pool` la descarta. Soltarla dos veces sigue siendo un error, como en `pg-pool`.
 */
function holdSlotWhileRetiring(client: TimedClient): void {
  const release: unknown = Reflect.get(client, "release");
  if (typeof release !== "function") return;
  let deferred = false;
  Reflect.set(client, "release", (error?: unknown): void => {
    if (deferred) {
      throw new Error("Release called on client which has already been released to the pool.");
    }
    const retired = client[RETIRED];
    if (retired === undefined) {
      Reflect.apply(release, client, [error]);
      return;
    }
    deferred = true;
    const reason = error instanceof Error ? error : client[EXPIRED];
    void retired.then(() => Reflect.apply(release, client, [reason]));
  });
}

/**
 * `connect` que mira el alcance de quien pide **al pedir**, no al entregar. `pool.query` de
 * `pg-pool` le pasa la conexión a la sentencia desde la función de vuelta de `connect`, y esa puede
 * correr en el alcance de otro: el de quien soltó la conexión que se entrega.
 */
function timedConnect(this: TimedPool, ...args: unknown[]): unknown {
  const limitMs = this[LIMITS][currentQueryDeadline()];
  const lend = (client: unknown) => {
    if (!(client instanceof TimedClient)) return;
    client[LIMIT] = limitMs;
    holdSlotWhileRetiring(client);
  };
  const [callback] = args;
  if (typeof callback === "function") {
    return Reflect.apply(Pool.prototype.connect, this, [
      (error: unknown, client: unknown, release: unknown) => {
        lend(client);
        const handed = client instanceof TimedClient ? Reflect.get(client, "release") : release;
        callback(error, client, handed);
      },
    ]);
  }
  const pending: unknown = Reflect.apply(Pool.prototype.connect, this, []);
  if (!isThenable(pending)) return pending;
  return Promise.resolve(pending).then((client) => {
    lend(client);
    return client;
  });
}

Object.defineProperty(TimedPool.prototype, "connect", {
  value: timedConnect,
  writable: true,
  configurable: true,
});
