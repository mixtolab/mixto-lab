/**
 * Un grupo fijo de hilos (`worker_threads`) para trabajo que gasta mucho procesador (ADR 0175).
 *
 * El reparto (el de la ADR 0114 para las consultas, aquí dentro del grupo):
 * - Cada trabajo tiene un dueño (la persona que pide). El hilo que se libera va al trabajo que
 *   espera cuyo dueño tiene menos hilos ocupados; si empatan, al dueño que hace más que no recibe
 *   un hilo (el que nunca recibió, primero) y, entre los trabajos de un mismo dueño, al que llegó
 *   primero (un trabajo que sigue conserva su lugar de llegada). No desempata el orden de llegada
 *   entre dueños: con un solo hilo, todos tienen cero ocupados cada vez que se libera, y los
 *   trabajos que una persona ya tenía en la cola pasarían antes que el de otra, uno por tramo.
 * - Un trabajo no se queda con el hilo hasta terminar si espera alguien de otro dueño con menos
 *   hilos: el grupo le pide el turno y el hilo lo devuelve en cuanto acaba la parte que está
 *   haciendo, si ya lleva `sliceMs` en ese tramo (`serveJobs`, `worker-serve.ts`). Quien pidió sigue
 *   con lo que falta en otra vuelta, en la cola. Lo que se devuelve es el turno, no el resultado: lo
 *   que el hilo ya entregó queda entregado y lo que falta se calcula igual en la vuelta siguiente.
 *   Entre los trabajos de un mismo dueño no hay turnos: el que tiene el hilo sigue hasta terminar
 *   (turnarse solo volvería a copiar la petición y retrasaría a todos).
 * - Un dueño tiene a lo más `queuePerOwnerMax` trabajos esperando: no deja la cola sin lugar a los
 *   demás.
 * - Cada trabajo pesa lo que ocupa su petición en la memoria del proceso (`open`), y la pesa desde
 *   que entra hasta que quien pide lo cierra (`release`), espere o corra: la petición vive en el
 *   proceso todo ese tiempo, y al hilo se copia recién cuando le toca (`#execute`), no al esperar.
 *   Los trabajos abiertos pesan a lo más `bytesMax`, sumados, y un dueño no abre uno nuevo si ya
 *   tiene la mitad: una persona no deja la memoria sin lugar a las demás.
 *
 * Quién corta cada espera, y en cuánto:
 * - Un trabajo nuevo que espera su turno: quien pidió (su señal) o, a lo más, `waitMs`.
 * - Un trabajo que sigue (uno abierto con `open` que ya tuvo hilo): su señal, que es obligatoria.
 *   Quien sigue un trabajo le pone su plazo total (`shape-runner.ts`).
 * - Un trabajo que corre: quien pidió (su señal, y el hilo se termina) o, si el hilo no entrega nada
 *   en `stepMs`, el grupo (el hilo se termina y el trabajo falla). Cada parte que el hilo entrega
 *   reinicia ese plazo; la suma la acota el plazo total de quien pide.
 * - La memoria de cada hilo la acota `memoryMb` (`resourceLimits`): al pasarse, V8 termina el hilo y
 *   el proceso no se entera más que por un error. Para que valga aunque el proceso haya arrancado
 *   con su propio máximo, ver `worker-heap.ts`.
 *
 * Topes: a lo más `size` hilos vivos, contando los que se están terminando (no se arranca uno nuevo
 * hasta que el viejo salió). Con `queueMax` trabajos nuevos esperando, el siguiente falla de
 * inmediato con `rate_limited`, y lo mismo con `queuePerOwnerMax` del mismo dueño: no se pierde
 * nada, quien pide puede reintentar. Un trabajo que sigue no pasa por esos topes (ya tenía lugar);
 * lo que acota cuántos hay son los bytes: los trabajos abiertos, nuevos o que siguen, pesan a lo más
 * `bytesMax`. El que no cabe falla al abrirse con `rate_limited` (`shape_rows_full`, o
 * `shape_person_rows_full` si es su dueño el que tiene la mitad), y el que pesa más que `bytesMax`
 * solo, con `validation_failed` (`shape_rows_too_big`): no cabría nunca. Un hilo que termina (por
 * plazo, memoria, cancelación o falla) no se reutiliza: el lugar queda libre y el siguiente trabajo
 * arranca uno limpio.
 *
 * El grupo no sabe qué trabajo hace: cada archivo de hilo habla con `serveJobs`
 * (`worker-serve.ts`). Este archivo no importa el motor.
 */
import type { ResourceLimits, Worker } from "node:worker_threads";
import { AppError } from "@mixto/core";
import { honorThreadMemoryLimits } from "./worker-heap";

export interface WorkerPoolOptions {
  /**
   * Arranca un hilo con esos límites. Quien lo pasa escribe `new Worker(new URL("./hilo", import.meta.url), …)`
   * tal cual: así el empaquetador de la app arma el archivo del hilo con lo que importa.
   */
  readonly spawn: (limits: ResourceLimits) => Worker;
  /** Cuántos hilos vivos a lo más, contando los que se están terminando. */
  readonly size: number;
  /** Tope de memoria de cada hilo, en MiB (el viejo de V8). */
  readonly memoryMb: number;
  /** Cuántos trabajos nuevos esperan a lo más su turno, sumando todos los dueños. */
  readonly queueMax: number;
  /** Cuántos trabajos de un mismo dueño esperan a lo más su turno. */
  readonly queuePerOwnerMax: number;
  /** Lo más que un trabajo nuevo espera su turno, en ms. */
  readonly waitMs: number;
  /** Lo más que pasa sin que el hilo entregue algo, en ms. */
  readonly stepMs: number;
  /** Lo menos que un hilo trabaja en un tramo antes de devolver el turno a quien espera, en ms. */
  readonly sliceMs: number;
  /** Lo más que pesan, sumados, los trabajos abiertos (`open`), en bytes. */
  readonly bytesMax: number;
}

/**
 * Un trabajo abierto (`WorkerPool.open`): su dueño, su peso y su lugar de llegada. Vale para todas
 * las vueltas del trabajo, y quien lo abrió lo cierra (`WorkerPool.release`) cuando termina.
 */
export interface WorkerJob {
  readonly owner: string;
  readonly bytes: number;
}

export type WorkerRunOptions =
  | {
      /**
       * De quién es el trabajo: el reparto mira cuántos hilos tiene cada dueño. Un trabajo de una
       * sola vuelta y sin peso: el grupo lo abre y lo cierra solo.
       */
      readonly owner: string;
      readonly signal?: AbortSignal | undefined;
    }
  | {
      /**
       * Un trabajo abierto con `open`. La primera vuelta es nueva; las siguientes siguen lo que el
       * hilo dejó al devolver el turno: no pasan por los topes de la cola ni por `waitMs`, y
       * conservan su lugar de llegada entre los trabajos de su dueño.
       */
      readonly job: WorkerJob;
      /** Quien sigue un trabajo no pasa por `waitMs`: su señal es lo que corta la espera. */
      readonly signal: AbortSignal;
    };

/** Por qué terminó un hilo sin terminar su trabajo. */
export type WorkerFailure =
  | { readonly kind: "memory" }
  | { readonly kind: "time" }
  | { readonly kind: "crashed"; readonly message: string };

export class WorkerFailed extends Error {
  readonly failure: WorkerFailure;
  /** Cuántas partes alcanzó a entregar antes de caer. */
  readonly delivered: number;
  constructor(failure: WorkerFailure, delivered: number) {
    super(`The worker ended: ${failure.kind}`);
    this.name = "WorkerFailed";
    this.failure = failure;
    this.delivered = delivered;
  }
}

/** Lo que el grupo le manda al hilo: el trabajo y la bandera con que le pide el turno. */
/**
 * Un pedido que se arma recién cuando le toca un hilo, en cada tramo (`#execute`): lo que devuelve
 * `build` viaja con sus `transfer` en la lista de transferencia, sin copiarse, y el hilo los
 * desprende al terminar el tramo (`serveJobs`), así su memoria se suelta en el acto (ADR 0189,
 * segunda ronda). Si el hilo cae, mueren con él. Quien pide guarda lo suyo para el tramo siguiente:
 * `build` arma lo de un tramo, no se lo quita a quien pide. Si no se llega a mandar, el grupo
 * desprende lo armado.
 */
export class TurnRequest {
  readonly build: () => { readonly request: unknown; readonly transfer: readonly ArrayBuffer[] };
  constructor(build: TurnRequest["build"]) {
    this.build = build;
  }
}

/** Suelta en el acto la memoria de un búfer que no se llegó a transferir. */
const detach = (buffer: ArrayBuffer): void => {
  if (!buffer.detached) buffer.transfer(0);
};

export interface WorkerEnvelope {
  readonly request: unknown;
  /** Lo que se transfirió con la petición: el hilo lo desprende al terminar el tramo. */
  readonly transferred: readonly ArrayBuffer[];
  /** Un `Int32Array` sobre esto: 1 quiere decir «alguien espera, devuelve el turno». */
  readonly turn: SharedArrayBuffer;
  readonly sliceMs: number;
}

/** Lo que el hilo le manda al grupo. */
export type WorkerMessage =
  | { readonly t: "part"; readonly value: unknown }
  | { readonly t: "done" }
  | { readonly t: "fail"; readonly message: string };

export interface WorkerPoolStats {
  /** Hilos vivos, también los que se están terminando. Nunca más que `size`. */
  readonly live: number;
  readonly busy: number;
  readonly queued: number;
}

interface Slot {
  readonly worker: Worker;
  readonly turnBuffer: SharedArrayBuffer;
  readonly turn: Int32Array;
  /** De quién es el trabajo que corre; `undefined` si está libre. */
  owner: string | undefined;
  /** Cuándo empezó el tramo que corre (para pedir primero el turno al que lleva más). */
  since: number;
  exited: boolean;
}

class OpenJob implements WorkerJob {
  readonly owner: string;
  /** Lo que pesa; solo sube (`grow`). */
  bytes: number;
  /** Lo que tiene de sobra (`spare`), y a quién se avisa cuando se le quita. */
  spare = 0;
  evict: (() => void) | undefined;
  /** Su lugar de llegada: lo conserva en todas sus vueltas. */
  readonly seq: number;
  /** Ya tuvo hilo: lo que sigue no pasa por los topes de la cola. */
  started = false;
  /** Tiene una vuelta en curso: un trabajo no pide dos a la vez. */
  turning = false;
  closed = false;
  constructor(owner: string, bytes: number, seq: number) {
    this.owner = owner;
    this.bytes = bytes;
    this.seq = seq;
  }
}

interface Waiter {
  readonly owner: string;
  readonly seq: number;
  readonly resumed: boolean;
  readonly grant: (slot: Slot) => void;
  readonly refuse: (error: unknown) => void;
}

const MIB = 1024 * 1024;

const cancelled = (): AppError =>
  new AppError("conflict", "The job was cancelled", { details: { reason: "cancelled" } });

const startFailed = (error: unknown): WorkerFailed =>
  new WorkerFailed(
    {
      kind: "crashed",
      message: error instanceof Error ? error.message : "The worker did not start",
    },
    0,
  );

export class WorkerPool {
  readonly #options: WorkerPoolOptions;
  readonly #slots = new Set<Slot>();
  /** Hilos que ya salieron del grupo y todavía no terminaron: cuentan como vivos hasta que salen. */
  readonly #retiring = new Set<Worker>();
  readonly #queue: Waiter[] = [];
  #seq = 0;
  /**
   * Cuándo recibió un hilo cada dueño, en orden (`#grants` crece en cada entrega): el desempate de
   * `#next`. Solo guarda a quien sirve para desempatar (`#forget`): no crece con cada persona que
   * alguna vez pidió.
   */
  readonly #served = new Map<string, number>();
  #grants = 0;
  /** Los trabajos abiertos, y cuánto pesan entre todos y por dueño (sin los dueños en cero). */
  readonly #open = new Set<OpenJob>();
  #reserved = 0;
  /** Lo de sobra de todos (`spare`): cabe junto a `#reserved` y es lo primero que se quita. */
  #spared = 0;
  readonly #reservedBy = new Map<string, number>();

  constructor(options: WorkerPoolOptions) {
    this.#options = options;
  }

  stats(): WorkerPoolStats {
    let busy = 0;
    for (const slot of this.#slots) if (slot.owner !== undefined) busy += 1;
    return { live: this.#live(), busy, queued: this.#queue.length };
  }

  /** Lo que pesan, sumados, los trabajos abiertos, en bytes. Nunca más que `bytesMax`. */
  reservedBytes(): number {
    return this.#reserved + this.#spared;
  }

  /**
   * Abre un trabajo de `bytes`: desde ahora y hasta `release`, ese peso cuenta para `bytesMax`. Lanza
   * `rate_limited` si no cabe ahora (`shape_rows_full`), o si su dueño ya tiene abierta la mitad
   * (`shape_person_rows_full`): lo que pide ya está en la memoria del proceso, y esperar no la
   * libera; rechazarlo, sí. Lanza `validation_failed` (`shape_rows_too_big`) si pesa más que
   * `bytesMax` solo. No espera nada: decide en el acto.
   */
  open(owner: string, bytes: number): WorkerJob {
    return this.#admit(owner, bytes);
  }

  #admit(owner: string, bytes: number): OpenJob {
    if (!Number.isFinite(bytes) || bytes < 0) throw new RangeError("The job weight is not valid");
    const max = this.#options.bytesMax;
    const maxMb = Math.floor(max / MIB);
    if (bytes > max) {
      throw new AppError("validation_failed", "The shape job does not fit in the shape memory", {
        details: { reason: "shape_rows_too_big", max: maxMb },
      });
    }
    if (this.#reserved + bytes > max) {
      throw new AppError("rate_limited", "The shape jobs in progress fill the shape memory", {
        details: { reason: "shape_rows_full", max: maxMb },
      });
    }
    // La mitad se mira antes de sumar el nuevo: el primer trabajo de un dueño entra aunque pese más
    // que la mitad (si no, uno grande no entraría nunca), y un dueño no suma otro si ya la tiene.
    if ((this.#reservedBy.get(owner) ?? 0) * 2 >= max && bytes > 0) {
      throw new AppError("rate_limited", "This person has too many shape jobs in progress", {
        details: { reason: "shape_person_rows_full", max: maxMb },
      });
    }
    const job = new OpenJob(owner, bytes, this.#seq++);
    this.#open.add(job);
    this.#reserved += bytes;
    this.#reservedBy.set(owner, (this.#reservedBy.get(owner) ?? 0) + bytes);
    this.#makeRoom();
    return job;
  }

  /**
   * Sube el peso de un trabajo abierto a `bytes`: lo que guarda resultó pesar más de lo que se contó
   * al abrirlo (la tabla de un pedido de formas, ADR 0189). Si ya pesa eso o más, no hace nada. Decide
   * en el acto, como `open`: lanza `shape_rows_too_big` si pasaría `bytesMax` solo y
   * `shape_rows_full` si no cabe ahora, y en los dos casos el trabajo sigue abierto con su peso de
   * antes. La regla de la mitad por dueño no se mira: no es un trabajo más, es el mismo.
   */
  grow(job: WorkerJob, bytes: number): void {
    if (!(job instanceof OpenJob) || job.closed || !this.#open.has(job)) {
      throw new Error("The job is not open");
    }
    if (!Number.isFinite(bytes) || bytes < 0) throw new RangeError("The job weight is not valid");
    if (bytes <= job.bytes) return;
    const max = this.#options.bytesMax;
    const maxMb = Math.floor(max / MIB);
    if (bytes > max) {
      throw new AppError("validation_failed", "The shape job does not fit in the shape memory", {
        details: { reason: "shape_rows_too_big", max: maxMb },
      });
    }
    const more = bytes - job.bytes;
    if (this.#reserved + more > max) {
      throw new AppError("rate_limited", "The shape jobs in progress fill the shape memory", {
        details: { reason: "shape_rows_full", max: maxMb },
      });
    }
    job.bytes = bytes;
    this.#reserved += more;
    this.#reservedBy.set(job.owner, (this.#reservedBy.get(job.owner) ?? 0) + more);
    this.#makeRoom();
  }

  /**
   * Deja que un trabajo abierto guarde además `bytes` de sobra: lo que ayuda pero no hace falta para
   * responder (los otros períodos de una comparación, ADR 0264). Solo si caben ahora; si no, devuelve
   * `false` y no cambia nada. Lo de sobra no rechaza a nadie: `open` y `grow` deciden sin contarlo, y
   * cuando necesitan ese lugar lo quitan y avisan con `evict`, que suelta esos datos en el acto.
   * Volver a llamar cambia cuánto es; con 0 ya no hay nada de sobra.
   */
  spare(job: WorkerJob, bytes: number, evict: () => void): boolean {
    if (!(job instanceof OpenJob) || job.closed || !this.#open.has(job)) {
      throw new Error("The job is not open");
    }
    if (!Number.isFinite(bytes) || bytes < 0) throw new RangeError("The job weight is not valid");
    const total = this.#reserved + this.#spared - job.spare + bytes;
    if (bytes > 0 && total > this.#options.bytesMax) return false;
    this.#spared += bytes - job.spare;
    job.spare = bytes;
    job.evict = bytes > 0 ? evict : undefined;
    return true;
  }

  /** Quita lo de sobra, lo más nuevo primero, hasta que todo vuelva a caber en `bytesMax`. */
  #makeRoom(): void {
    const max = this.#options.bytesMax;
    if (this.#reserved + this.#spared <= max) return;
    for (const job of [...this.#open].reverse()) {
      if (job.spare === 0) continue;
      const { evict } = job;
      this.#spared -= job.spare;
      job.spare = 0;
      job.evict = undefined;
      evict?.();
      if (this.#reserved + this.#spared <= max) return;
    }
  }

  /** Cierra un trabajo abierto: su peso deja de contar. Cerrarlo dos veces no hace nada. */
  release(job: WorkerJob): void {
    if (!(job instanceof OpenJob) || job.closed || !this.#open.has(job)) return;
    job.closed = true;
    this.#open.delete(job);
    this.#reserved -= job.bytes;
    this.#spared -= job.spare;
    job.spare = 0;
    job.evict = undefined;
    const left = (this.#reservedBy.get(job.owner) ?? 0) - job.bytes;
    if (left > 0) this.#reservedBy.set(job.owner, left);
    else this.#reservedBy.delete(job.owner);
  }

  /**
   * Corre un trabajo: manda `request` a un hilo y entrega cada parte a `onPart` en el orden en
   * que el hilo las produce. Termina cuando el hilo dice que acabó, que puede ser antes de entregar
   * todo si devolvió el turno: quien pide sabe cuánto le falta y lo pide otra vez con el mismo `job`.
   * Lanza `WorkerFailed` si el hilo cae, y un `AppError` si el trabajo no llegó a empezar (cola
   * llena, espera larga) o se canceló.
   */
  async run(
    request: unknown,
    onPart: (value: unknown) => void,
    options: WorkerRunOptions,
  ): Promise<void> {
    const { signal } = options;
    if (signal?.aborted) throw cancelled();
    if ("job" in options) {
      const { job } = options;
      if (!(job instanceof OpenJob) || !this.#open.has(job) || job.turning) {
        throw new Error("The job is not open in this pool, or it already has a turn");
      }
      await this.#turn(job, request, onPart, signal);
      return;
    }
    const job = this.#admit(options.owner, 0);
    try {
      await this.#turn(job, request, onPart, signal);
    } finally {
      this.release(job);
    }
  }

  async #turn(
    job: OpenJob,
    request: unknown,
    onPart: (value: unknown) => void,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    job.turning = true;
    try {
      const slot = await this.#take(job, signal);
      job.started = true;
      try {
        // La señal pudo cortarse entre que se dio el hilo y ahora: no se le manda nada.
        if (signal?.aborted) throw cancelled();
        await this.#execute(slot, request, onPart, signal);
      } finally {
        // Un hilo que ya no sirve (terminó, cayó o lo cortamos) deja su lugar cuando sale.
        if (this.#slots.has(slot)) slot.owner = undefined;
        this.#dispatch();
      }
    } finally {
      job.turning = false;
    }
  }

  /** Termina todos los hilos y rechaza lo que espera. Las pruebas y el cierre del proceso. */
  async close(): Promise<void> {
    this.#served.clear();
    this.#open.clear();
    this.#reserved = 0;
    this.#spared = 0;
    this.#reservedBy.clear();
    const waiting = this.#queue.splice(0);
    for (const waiter of waiting) waiter.refuse(cancelled());
    const slots = [...this.#slots];
    this.#slots.clear();
    await Promise.all(slots.map((slot) => slot.worker.terminate()));
  }

  #live(): number {
    return this.#slots.size + this.#retiring.size;
  }

  #busyOf(owner: string): number {
    let busy = 0;
    for (const slot of this.#slots) if (slot.owner === owner) busy += 1;
    return busy;
  }

  #spawn(owner: string): Slot {
    honorThreadMemoryLimits();
    const worker = this.#options.spawn({ maxOldGenerationSizeMb: this.#options.memoryMb });
    this.#served.set(owner, ++this.#grants);
    // Libre, no retiene al proceso; ocupado, sí (ver `#execute`).
    worker.unref();
    const turnBuffer = new SharedArrayBuffer(4);
    const slot: Slot = {
      worker,
      turnBuffer,
      turn: new Int32Array(turnBuffer),
      owner,
      since: performance.now(),
      exited: false,
    };
    this.#slots.add(slot);
    // Un hilo libre que cae sale del grupo; sin un oyente de `error`, la falla tumbaría al proceso.
    worker.on("error", () => undefined);
    worker.on("exit", () => {
      slot.exited = true;
      this.#slots.delete(slot);
      this.#dispatch();
    });
    return slot;
  }

  /** Le da el hilo a un trabajo. Lo que corría ahí ya terminó: la bandera vuelve a cero. */
  #assign(slot: Slot, owner: string): Slot {
    this.#served.set(owner, ++this.#grants);
    slot.owner = owner;
    slot.since = performance.now();
    Atomics.store(slot.turn, 0, 0);
    return slot;
  }

  /** Un hilo libre, uno nuevo si cabe, o un lugar en la cola. */
  #take(job: OpenJob, signal: AbortSignal | undefined): Promise<Slot> {
    const { owner } = job;
    const resumed = job.started;
    // Con alguien esperando no hay hilo libre ni lugar (`#dispatch` los reparte en el acto), así
    // que esto no se adelanta a nadie.
    if (this.#queue.length === 0) {
      for (const slot of this.#slots) {
        if (slot.owner === undefined) return Promise.resolve(this.#assign(slot, owner));
      }
      if (this.#live() < this.#options.size) {
        try {
          return Promise.resolve(this.#spawn(owner));
        } catch (error) {
          return Promise.reject(startFailed(error));
        }
      }
    }
    if (!resumed) {
      const fresh = this.#queue.filter((waiter) => !waiter.resumed).length;
      if (fresh >= this.#options.queueMax) {
        return Promise.reject(
          new AppError("rate_limited", "Too many shape jobs are waiting", {
            details: { reason: "shape_queue_full", max: this.#options.queueMax },
          }),
        );
      }
      const mine = this.#queue.filter((waiter) => !waiter.resumed && waiter.owner === owner).length;
      if (mine >= this.#options.queuePerOwnerMax) {
        return Promise.reject(
          new AppError("rate_limited", "This person has too many shape jobs waiting", {
            details: { reason: "shape_person_queue_full", max: this.#options.queuePerOwnerMax },
          }),
        );
      }
    }
    return new Promise<Slot>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const leave = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        const at = this.#queue.indexOf(waiter);
        if (at >= 0) this.#queue.splice(at, 1);
        this.#askTurns();
      };
      const waiter: Waiter = {
        owner,
        seq: job.seq,
        resumed,
        grant: (slot) => {
          leave();
          resolve(slot);
        },
        refuse: (error) => {
          leave();
          reject(error);
        },
      };
      const onAbort = () => waiter.refuse(cancelled());
      if (!resumed) {
        timer = setTimeout(
          () =>
            waiter.refuse(
              new AppError("rate_limited", "A shape job waited too long for a free worker", {
                details: { reason: "shape_queue_timeout", waitMs: this.#options.waitMs },
              }),
            ),
          this.#options.waitMs,
        );
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#queue.push(waiter);
      this.#askTurns();
    });
  }

  /**
   * El que espera y le toca: el de menos hilos de su dueño; si empatan, el del dueño que hace más que
   * no recibe un hilo (nunca, primero); y entre los de un mismo dueño, el que llegó primero.
   */
  #next(): Waiter | undefined {
    let best: Waiter | undefined;
    let bestKey: readonly [number, number, number] = [Infinity, Infinity, Infinity];
    for (const waiter of this.#queue) {
      const key = [
        this.#busyOf(waiter.owner),
        this.#served.get(waiter.owner) ?? 0,
        waiter.seq,
      ] as const;
      if (
        key[0] < bestKey[0] ||
        (key[0] === bestKey[0] &&
          (key[1] < bestKey[1] || (key[1] === bestKey[1] && key[2] < bestKey[2])))
      ) {
        best = waiter;
        bestKey = key;
      }
    }
    return best;
  }

  /**
   * Olvida cuándo recibió un hilo un dueño que ya no está (sin hilo ni trabajo esperando), si lo
   * recibió antes que todos los que están. Si vuelve, cuenta como quien nunca recibió, y eso lo
   * ordena igual que su número viejo frente a los que están: antes de los que recibieron después que
   * él, y detrás de los que esperan sin haber recibido nunca (llegaron antes). Al que recibió después
   * que alguno de los que están no se lo olvida todavía: volver como «nunca» lo adelantaría.
   * Un trabajo que devuelve el turno deja a su dueño un momento sin hilo ni lugar en la cola, hasta
   * que pide lo que falta: por eso no basta con olvidar a todo el que no está.
   */
  #forget(): void {
    const present = new Set<string>();
    for (const slot of this.#slots) if (slot.owner !== undefined) present.add(slot.owner);
    for (const waiter of this.#queue) present.add(waiter.owner);
    let oldest = Infinity;
    for (const owner of present) oldest = Math.min(oldest, this.#served.get(owner) ?? Infinity);
    for (const [owner, grant] of this.#served) {
      if (!present.has(owner) && grant < oldest) this.#served.delete(owner);
    }
  }

  /** Reparte los hilos libres y los lugares que quedaron entre los que esperan. */
  #dispatch(): void {
    for (;;) {
      const waiter = this.#next();
      if (waiter === undefined) break;
      let free: Slot | undefined;
      for (const slot of this.#slots) {
        if (slot.owner === undefined) {
          free = slot;
          break;
        }
      }
      if (free !== undefined) {
        waiter.grant(this.#assign(free, waiter.owner));
      } else if (this.#live() < this.#options.size) {
        try {
          waiter.grant(this.#spawn(waiter.owner));
        } catch (error) {
          waiter.refuse(startFailed(error));
        }
      } else {
        break;
      }
    }
    this.#forget();
    this.#askTurns();
  }

  /**
   * Pide el turno a tantos hilos ocupados como trabajos esperan y merecen uno: el que espera merece
   * el hilo de un dueño que tiene más hilos que el suyo. Primero a los dueños con más hilos y, entre
   * ellos, al tramo que lleva más. A los demás se les retira el pedido. Un trabajo no le pide el
   * turno a otro de su mismo dueño: el que tiene el hilo sigue hasta terminar, y el que espera entra
   * cuando se libera (ADR 0175, «Cuarta ronda»).
   */
  #askTurns(): void {
    const running = [...this.#slots].filter((slot) => slot.owner !== undefined);
    const held = new Map<string, number>();
    for (const slot of running) {
      const owner = slot.owner ?? "";
      held.set(owner, (held.get(owner) ?? 0) + 1);
    }
    const order = running.sort(
      (a, b) =>
        (held.get(b.owner ?? "") ?? 0) - (held.get(a.owner ?? "") ?? 0) || a.since - b.since,
    );
    const asked = new Set<Slot>();
    for (const waiter of this.#queue) {
      const mine = held.get(waiter.owner) ?? 0;
      const slot = order.find(
        (candidate) => !asked.has(candidate) && (held.get(candidate.owner ?? "") ?? 0) > mine,
      );
      if (slot !== undefined) asked.add(slot);
    }
    for (const slot of running) Atomics.store(slot.turn, 0, asked.has(slot) ? 1 : 0);
  }

  #execute(
    slot: Slot,
    request: unknown,
    onPart: (value: unknown) => void,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const { worker } = slot;
    return new Promise<void>((resolve, reject) => {
      let delivered = 0;
      let timer: NodeJS.Timeout | undefined;
      const retire = () => {
        this.#slots.delete(slot);
        if (slot.exited) return;
        // Sigue vivo hasta que sale: cuenta para el tope y su salida reparte el lugar.
        this.#retiring.add(worker);
        worker.once("exit", () => {
          this.#retiring.delete(worker);
          this.#dispatch();
        });
        void worker.terminate();
      };
      const finish = (error?: unknown) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        worker.off("message", onMessage);
        worker.off("error", onError);
        worker.off("exit", onExit);
        if (error === undefined) {
          worker.unref();
          resolve();
        } else {
          retire();
          reject(error);
        }
      };
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(
          () => finish(new WorkerFailed({ kind: "time" }, delivered)),
          this.#options.stepMs,
        );
      };
      const onMessage = (message: WorkerMessage) => {
        if (message.t === "part") {
          delivered += 1;
          try {
            onPart(message.value);
          } catch (error) {
            finish(error);
            return;
          }
          arm();
        } else if (message.t === "done") {
          finish();
        } else {
          finish(new WorkerFailed({ kind: "crashed", message: message.message }, delivered));
        }
      };
      const onError = (error: Error) => {
        const memory = Reflect.get(error, "code") === "ERR_WORKER_OUT_OF_MEMORY";
        finish(
          new WorkerFailed(
            memory ? { kind: "memory" } : { kind: "crashed", message: error.message },
            delivered,
          ),
        );
      };
      const onExit = () => {
        finish(new WorkerFailed({ kind: "crashed", message: "The worker exited" }, delivered));
      };
      const onAbort = () => finish(cancelled());
      worker.ref();
      worker.on("message", onMessage);
      worker.on("error", onError);
      worker.on("exit", onExit);
      signal?.addEventListener("abort", onAbort, { once: true });
      arm();
      let transfer: readonly ArrayBuffer[] = [];
      try {
        const outgoing =
          request instanceof TurnRequest ? request.build() : { request, transfer: [] };
        transfer = outgoing.transfer;
        const envelope: WorkerEnvelope = {
          request: outgoing.request,
          transferred: transfer,
          turn: slot.turnBuffer,
          sliceMs: this.#options.sliceMs,
        };
        worker.postMessage(envelope, [...transfer]);
      } catch (error) {
        // Lo que no se puede copiar al hilo (una función, por ejemplo) es un error de quien llama.
        // Lo que se armó para transferir y no se transfirió se suelta aquí.
        for (const buffer of transfer) detach(buffer);
        finish(error);
      }
    });
  }
}
