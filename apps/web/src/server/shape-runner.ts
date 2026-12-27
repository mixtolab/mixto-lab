/**
 * Aplica formas fuera del hilo del proceso (ADR 0175). Una forma es trabajo sincrónico
 * que, con los topes de fábrica, puede dejar al proceso casi 4 s sin atender a nadie: aquí corre en
 * un grupo fijo de `worker_threads`, con tope de memoria y de tiempo por forma.
 *
 * Los hilos se reparten por persona (`worker-pool.ts`): un pedido no se queda con su hilo hasta
 * terminar si espera otra persona con menos hilos. Entonces el hilo vuelve después de la forma que
 * está haciendo (cuando el tramo ya lleva `SHAPE_SLICE_MS`), le toca a esa persona, y lo que falta del
 * pedido vuelve a la cola. Entre los pedidos de una misma persona no hay turnos: el primero sigue
 * hasta terminar. Cada pedido tiene un plazo total, `SHAPE_DEADLINE_MS`: pasado, las formas que
 * faltan salen con `shape_too_heavy` y `skipped: true`, y las que ya salieron se quedan.
 *
 * Un pedido no guarda sus filas: al llegar las pasa a una tabla por columnas (ADR 0189), y desde ahí
 * vive en la memoria del proceso solo la tabla mientras el pedido está en curso, espere o corra. Al
 * hilo le llega una copia de la tabla recién cuando le toca. Lo que pesa el pedido (lo más entre
 * `resultMemoryBytes` de sus filas y su tabla, `packedWeight`) cuenta para `rowsMb`, el tope de la
 * talla: el pedido que no cabe recibe `rate_limited` (`shape_rows_full`, o `shape_person_rows_full`
 * si su persona ya tiene la mitad) en el acto, y sus filas se liberan. Uno que no cabría ni solo sale
 * con sus formas en `shape_too_heavy` (`limit: "rows"`, `skipped: true`).
 *
 * Las formas que se comparan (ADR 0264) llevan además los resultados de sus otros períodos. La
 * comparación nunca deja sin sus datos actuales a una forma, ni de este pedido ni de otro: lo que
 * pesan los otros períodos va de sobra (`WorkerPool.spare`), así que no rechaza a nadie y es lo
 * primero que se suelta cuando otro pedido necesita el lugar; y una forma que comparando mata al
 * hilo se vuelve a pedir sin comparar. En esos casos la forma dice que su comparación falló.
 *
 * Qué pasa cuando algo falla:
 * - Una forma que pasa el tope de memoria o de tiempo de su hilo termina ese hilo y sale como su
 *   propio resultado con error (`shape_too_heavy`); las demás formas del pedido siguen en un hilo
 *   nuevo. Si en un mismo pedido caen `SHAPE_RESTARTS_MAX` hilos, las formas que faltan salen con
 *   el mismo error sin correr: así un pedido de miles de formas pesadas no arranca miles de hilos.
 * - Quien pide deja de esperar (su señal): el hilo se termina y el pedido falla con `cancelled`.
 * - El motor falla por algo del pedido entero (una zona o un idioma que no existen): el pedido falla
 *   con ese mismo error (`invalid_timezone`, `invalid_locale`), como en el hilo del proceso.
 * - El hilo no arranca, o cae por algo que no es memoria ni tiempo: el pedido falla con `internal`.
 *   En una plataforma sin hilos, ninguna forma se calcula (no se vuelve al hilo del proceso: eso
 *   dejaría de atender a todos). Nunca se entrega un número a medias.
 */
import { serialize } from "node:v8";
import { Worker, type WorkerOptions } from "node:worker_threads";
import { type AppConfig, AppError, PAGE_MAX_DATASETS, SIZE_MACHINES } from "@mixto/core";
import {
  cancelledError,
  copyForTurn,
  type PackedRows,
  packedWeight,
  packRowsInTurns,
  releasePacked,
  resultMemoryBytes,
} from "@mixto/query";
import { getConfig } from "./config";
import type { WidgetDataCheck } from "./page-references";
import type { ShapeOutcome } from "./query-shape";
import {
  type CompareJob,
  isReviewPart,
  isShapePart,
  type PackedShapeJob,
  type ReviewJob,
  type ShapeFailure,
  type ShapeJob,
} from "./shape-protocol";
import {
  TurnRequest,
  WorkerFailed,
  type WorkerJob,
  WorkerPool,
  type WorkerPoolOptions,
} from "./worker-pool";

/**
 * Pedidos de una persona que esperan un hilo: los datasets de una página entera, así una página no
 * se rechaza a sí misma aunque la ruta en lote pida todos sus datasets a la vez.
 */
export const SHAPE_QUEUE_PER_PERSON = PAGE_MAX_DATASETS;
/** Pedidos nuevos que esperan un hilo, sumando a todos: una persona no ocupa más de la mitad. */
export const SHAPE_QUEUE_MAX = 2 * SHAPE_QUEUE_PER_PERSON;
/** Lo más que un pedido nuevo espera su primer turno, en ms. */
export const SHAPE_WAIT_MS = 15_000;
/** Lo más que tarda una forma, en ms. */
export const SHAPE_STEP_MS = 30_000;
/**
 * Lo menos que un pedido trabaja en su hilo antes de devolverlo a quien espera, en ms. Cada tramo le
 * manda al hilo una copia de la tabla del pedido (ADR 0189), mucho menos que el clon de las filas que
 * se mandaba antes (hasta unos 90 ms con 50 MiB, ADR 0175, «Medido»): con un tramo de 1 s, la copia
 * de más es una parte chica del tramo, y solo cuando alguien espera.
 */
export const SHAPE_SLICE_MS = 1_000;
/**
 * Lo más que dura un pedido entero, desde que llega, en ms. Pasado, las formas que faltan salen con
 * `shape_too_heavy` (`limit: "time"`, `skipped: true`) y las que ya salieron se quedan.
 */
export const SHAPE_DEADLINE_MS = 60_000;
/** Hilos que un mismo pedido puede perder antes de dar por pesadas las formas que faltan. */
export const SHAPE_RESTARTS_MAX = 3;

export interface ShapeRunnerOptions
  extends Pick<
    WorkerPoolOptions,
    "size" | "memoryMb" | "queueMax" | "queuePerOwnerMax" | "waitMs" | "stepMs" | "sliceMs"
  > {
  /** Lo más que dura un pedido entero, en ms. */
  readonly deadlineMs: number;
  /** Lo más que ocupan, sumadas, las filas de los pedidos en curso, en MiB (`resultMemoryBytes`). */
  readonly rowsMb: number;
  /** Cómo arranca el hilo: en las pruebas, `execArgv` que le entrega su archivo ya compilado. */
  readonly workerOptions?: Pick<WorkerOptions, "execArgv"> | undefined;
  readonly restartsMax?: number | undefined;
}

/**
 * Cuántos hilos, con cuánta memoria cada uno y cuánto pueden ocupar las filas de los pedidos en
 * curso, según la configuración de la instalación: lo que diga `SHAPE_WORKERS`,
 * `SHAPE_WORKER_MEMORY_MB` y `SHAPE_ROWS_MB`, o lo de su talla (`INSTALLATION_SIZE`,
 * `SIZE_MACHINES`). Con lo de la talla, la forma más pesada con la cola llena cabe en la memoria
 * que la talla le deja a la app (ADR 0175, «Tercera ronda» y «Cuarta ronda»).
 */
export function shapePoolOf(
  config: Pick<
    AppConfig,
    "INSTALLATION_SIZE" | "SHAPE_WORKERS" | "SHAPE_WORKER_MEMORY_MB" | "SHAPE_ROWS_MB"
  >,
): ShapePool {
  const machine = SIZE_MACHINES[config.INSTALLATION_SIZE];
  return {
    size: config.SHAPE_WORKERS ?? machine.shapeWorkers,
    memoryMb: config.SHAPE_WORKER_MEMORY_MB ?? machine.shapeWorkerMemoryMb,
    rowsMb: config.SHAPE_ROWS_MB ?? machine.shapeRowsMb,
  };
}

/** Lo que sale de la instalación: no tiene valor de fábrica en este archivo. */
export type ShapePool = Pick<ShapeRunnerOptions, "size" | "memoryMb" | "rowsMb">;

const DEFAULTS = {
  queueMax: SHAPE_QUEUE_MAX,
  queuePerOwnerMax: SHAPE_QUEUE_PER_PERSON,
  waitMs: SHAPE_WAIT_MS,
  stepMs: SHAPE_STEP_MS,
  sliceMs: SHAPE_SLICE_MS,
  deadlineMs: SHAPE_DEADLINE_MS,
} as const;

const HEAVY_MESSAGES = {
  memory: "The shape needs more memory than a worker has",
  time: "The shape did not finish within the time limit",
  rows: "The rows of this request take more memory than shapes may use",
} as const;

function heavyError(limit: keyof typeof HEAVY_MESSAGES, max: number, skipped: boolean) {
  return new AppError("validation_failed", HEAVY_MESSAGES[limit], {
    details: {
      reason: "shape_too_heavy",
      limit,
      max,
      ...(skipped ? { skipped: true } : {}),
    },
  });
}

const failureOf = (failure: ShapeFailure): AppError =>
  new AppError(failure.code, failure.message, { details: failure.details });

/** Lo que un pedido guarda para comparar, mientras compara: se puede soltar en cualquier momento. */
class Comparing {
  readonly datasetMeasures: CompareJob["datasetMeasures"];
  /** Las comparaciones que todavía se piden. */
  readonly tasks: Map<string, NonNullable<ReturnType<CompareJob["tasks"]["get"]>>>;
  /** Las que ya no se van a pedir, y por qué. */
  readonly failed = new Map<string, AppError>();
  /** Las filas de los otros períodos que faltan pasar a tabla. */
  readonly #pending: ShapeJob["input"][];
  /** Sus tablas ya armadas, en el orden de `others`. */
  readonly tables: PackedRows[] = [];

  constructor(compare: CompareJob) {
    this.datasetMeasures = compare.datasetMeasures;
    this.tasks = new Map(compare.tasks);
    this.#pending = [...compare.others];
  }

  /** Lo que ocupan las filas que faltan pasar a tabla. */
  rowsBytes(): number {
    return this.#pending.reduce((sum, rows) => sum + resultMemoryBytes(rows), 0);
  }

  async pack(signal: AbortSignal): Promise<void> {
    for (let rows = this.#pending.shift(); rows !== undefined; rows = this.#pending.shift()) {
      const table = await packRowsInTurns(rows, { signal });
      // Mientras se armaba pudo soltarse todo.
      if (this.tasks.size === 0) releasePacked(table);
      else this.tables.push(table);
    }
  }

  /** No se compara nada más: suelta las filas y las tablas de los otros períodos. */
  drop(reason: () => AppError): void {
    for (const name of this.tasks.keys()) this.failed.set(name, reason());
    this.tasks.clear();
    this.#pending.length = 0;
    for (const table of this.tables.splice(0)) releasePacked(table);
  }
}

/**
 * Las mismas formas: la que pidió compararse, ya no se pide y no llegó a compararse dice que su
 * comparación falló. La que alcanzó a salir comparada se queda así.
 */
function uncompared(
  done: Map<string, ShapeOutcome>,
  failed: ReadonlyMap<string, AppError>,
): Map<string, ShapeOutcome> {
  for (const [name, error] of failed) {
    const outcome = done.get(name);
    if (outcome?.ok && outcome.compared === undefined) {
      done.set(name, { ...outcome, compared: { ok: false, error } });
    }
  }
  return done;
}

/** La revisión de una página: cada widget con datos, o el tope que no la dejó terminar. */
export type ReviewOutcome =
  | { readonly ok: true; readonly widgets: ReadonlyMap<number, WidgetDataCheck> }
  | { readonly ok: false; readonly limit: keyof typeof HEAVY_MESSAGES; readonly max: number };

export class ShapeRunner {
  readonly #options: ShapeRunnerOptions;
  readonly #pool: WorkerPool;

  /** `size`, `memoryMb` y `rowsMb` salen de la instalación (`shapePoolOf`): no hay valor de fábrica aquí. */
  constructor(options: ShapePool & Partial<ShapeRunnerOptions>) {
    this.#options = { ...DEFAULTS, ...options };
    this.#pool = new WorkerPool({
      // Tal cual, `new Worker(new URL(…, import.meta.url))`: así Next arma el hilo con todo lo que
      // importa, también en la salida `standalone` (probado en el ADR 0175).
      spawn: (resourceLimits) =>
        new Worker(new URL("./shape-worker.ts", import.meta.url), {
          ...this.#options.workerOptions,
          resourceLimits,
        }),
      size: this.#options.size,
      memoryMb: this.#options.memoryMb,
      queueMax: this.#options.queueMax,
      queuePerOwnerMax: this.#options.queuePerOwnerMax,
      waitMs: this.#options.waitMs,
      stepMs: this.#options.stepMs,
      sliceMs: this.#options.sliceMs,
      bytesMax: this.#options.rowsMb * 1024 * 1024,
    });
  }

  /** Lo que ocupan, sumadas, las filas de los pedidos en curso, en bytes. */
  reservedBytes(): number {
    return this.#pool.reservedBytes();
  }

  stats() {
    return this.#pool.stats();
  }

  close(): Promise<void> {
    return this.#pool.close();
  }

  /**
   * Revisa los datos de los widgets de una página (ADR 0177) en los mismos hilos que las formas:
   * el mismo reparto por persona, el mismo turno entre un widget y otro y el mismo plazo total.
   * Una revisión a medias no sirve de nada: si pasa un tope, lo dice y no entrega ninguna parte.
   * Si no cabe o no consigue hilo ahora, falla con `rate_limited`, como un pedido de formas.
   */
  async review(job: ReviewJob, owner: string, signal?: AbortSignal): Promise<ReviewOutcome> {
    if (signal?.aborted) throw cancelledError();
    const { deadlineMs, stepMs, memoryMb, rowsMb } = this.#options;
    let ticket: WorkerJob;
    try {
      // Lo que ocupa copiarlo al hilo: aquí no hay filas que medir.
      ticket = this.#pool.open(owner, serialize(job).byteLength);
    } catch (error) {
      if (!(error instanceof AppError) || error.details.reason !== "shape_rows_too_big")
        throw error;
      return { ok: false, limit: "rows", max: rowsMb };
    }
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), deadlineMs);
    const cut = signal === undefined ? deadline.signal : AbortSignal.any([signal, deadline.signal]);
    const done = new Map<number, WidgetDataCheck>();
    const failed = () =>
      new AppError("internal", "The shape worker failed", {
        details: { reason: "shape_worker_failed" },
      });
    try {
      for (;;) {
        const remaining = job.widgets.filter((task) => !done.has(task.index));
        if (remaining.length === 0) return { ok: true, widgets: done };
        const before = done.size;
        try {
          await this.#pool.run(
            { ...job, widgets: remaining },
            (value) => {
              if (!isReviewPart(value)) throw new Error("The shape worker sent something unknown");
              done.set(value.index, value.check);
            },
            { job: ticket, signal: cut },
          );
        } catch (error) {
          if (signal?.aborted) throw cancelledError();
          if (deadline.signal.aborted) return { ok: false, limit: "time", max: deadlineMs };
          if (!(error instanceof WorkerFailed)) throw error;
          const { kind } = error.failure;
          if (kind === "crashed") throw failed();
          return { ok: false, limit: kind, max: kind === "memory" ? memoryMb : stepMs };
        }
        // Cada vuelta entrega al menos un widget; si no, el hilo no cumple.
        if (done.size === before) throw failed();
      }
    } finally {
      clearTimeout(timer);
      this.#pool.release(ticket);
    }
  }

  /**
   * Cada forma del trabajo, en el orden en que se pidió. `owner` es quien pide (la persona): el
   * grupo reparte los hilos entre dueños. Lo cortan la señal de quien pide (falla con `cancelled`)
   * y el plazo total del pedido (las formas que faltan salen con `shape_too_heavy`). Si sus filas no
   * caben ahora entre las de los pedidos en curso, falla con `rate_limited` sin esperar.
   *
   * El pedido se abre con el peso de sus filas antes de devolver la promesa (así `rate_limited` sale
   * en el acto), y las filas se pasan a una tabla por columnas por tandas que ceden el turno
   * (`packRowsInTurns`, ADR 0189): el proceso sigue atendiendo mientras tanto. Si la tabla pesa más
   * que las filas, el pedido crece a lo que pesa (`grow`). Desde ahí el pedido solo guarda la tabla:
   * quien pide puede soltar las filas en cuanto llama (`runShapedQuery` no las guarda mientras
   * espera), y nada de aquí las guarda después de armarla. A cada tramo, el hilo recibe una copia de
   * la tabla que se transfiere sin pasar por el clon estructurado y que él desprende al terminar.
   * El plazo total corre desde que se abre el pedido: también corta el armado.
   */
  run(
    job: ShapeJob,
    owner: string,
    signal?: AbortSignal | undefined,
  ): Promise<Map<string, ShapeOutcome>> {
    try {
      if (signal?.aborted) throw cancelledError();
      const rowsBytes = resultMemoryBytes(job.input);
      const max = this.#options.rowsMb * 1024 * 1024;
      // Lo que no cabría ni solo no se arma: sale por `shape_rows_too_big` sin pasar a la tabla.
      if (rowsBytes > max) return Promise.resolve(this.#tooBig(job.shapes));
      const { shapes, context } = job;
      const opened = this.#open(owner, shapes, rowsBytes);
      if (opened instanceof Map) return Promise.resolve(opened);
      const comparing = job.compare === undefined ? undefined : new Comparing(job.compare);
      const full = () => heavyError("rows", this.#options.rowsMb, true);
      // Los otros períodos van de sobra: si no caben, o cuando otro necesite el lugar, se sueltan.
      const spare = (bytes: number) => {
        if (comparing === undefined || comparing.tasks.size === 0) return;
        const drop = () => comparing.drop(full);
        if (!this.#pool.spare(opened, bytes, drop)) {
          drop();
          this.#pool.spare(opened, 0, drop);
        }
      };
      spare(comparing?.rowsBytes() ?? 0);
      const { deadlineMs } = this.#options;
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(), deadlineMs);
      const cut =
        signal === undefined ? deadline.signal : AbortSignal.any([signal, deadline.signal]);
      // Ninguna función de aquí en adelante nombra `job`: lo que espera no guarda las filas.
      const packing = packRowsInTurns(job.input, { signal: cut }).then(async (packed) => {
        await comparing?.pack(cut);
        return packed;
      });
      return packing.then(
        (packed) => {
          const release = () => {
            clearTimeout(timer);
            this.#pool.release(opened);
            releasePacked(packed);
            comparing?.drop(full);
          };
          let grown: Map<string, ShapeOutcome> | undefined;
          try {
            grown = this.#grow(opened, shapes, packedWeight(packed, rowsBytes));
            // Las tablas pueden pesar más que sus filas.
            spare(comparing?.tables.reduce((sum, table) => sum + packedWeight(table, 0), 0) ?? 0);
          } catch (error) {
            release();
            throw error;
          }
          if (grown !== undefined) {
            release();
            return grown;
          }
          const turn = { shapes, context, signal, deadline, timer, cut };
          return this.#runPacked(packed, comparing, opened, turn);
        },
        (error: unknown) => {
          clearTimeout(timer);
          this.#pool.release(opened);
          if (signal?.aborted) throw cancelledError();
          if (deadline.signal.aborted) {
            const late = new Map<string, ShapeOutcome>();
            for (const [name] of shapes) {
              late.set(name, { ok: false, error: heavyError("time", deadlineMs, true) });
            }
            return late;
          }
          throw error;
        },
      );
    } catch (error) {
      return Promise.reject(error);
    }
  }

  /**
   * Sube el peso del pedido a lo que pesa con su tabla. Si no cabría ni solo, devuelve el mapa en que
   * cada forma lo dice; si no cabe ahora, lanza `rate_limited`. Si cabe, no devuelve nada.
   */
  #grow(
    ticket: WorkerJob,
    shapes: ShapeJob["shapes"],
    bytes: number,
  ): Map<string, ShapeOutcome> | undefined {
    try {
      this.#pool.grow(ticket, bytes);
      return undefined;
    } catch (error) {
      if (!(error instanceof AppError) || error.details.reason !== "shape_rows_too_big")
        throw error;
      return this.#tooBig(shapes);
    }
  }

  /**
   * Abre el trabajo con su peso. Si no cabría ni solo, ninguna forma corre y cada una lo dice (es
   * el mapa que devuelve). Lo demás (no cabe ahora) es `rate_limited` para quien pide.
   */
  #open(
    owner: string,
    shapes: ShapeJob["shapes"],
    bytes: number,
  ): WorkerJob | Map<string, ShapeOutcome> {
    try {
      return this.#pool.open(owner, bytes);
    } catch (error) {
      if (!(error instanceof AppError) || error.details.reason !== "shape_rows_too_big")
        throw error;
      return this.#tooBig(shapes);
    }
  }

  /** Un pedido cuyas filas no cabrían ni solas: ninguna forma corre, y cada una lo dice. */
  #tooBig(shapes: ShapeJob["shapes"]): Map<string, ShapeOutcome> {
    const done = new Map<string, ShapeOutcome>();
    for (const [name] of shapes) {
      done.set(name, { ok: false, error: heavyError("rows", this.#options.rowsMb, true) });
    }
    return done;
  }

  async #runPacked(
    packed: PackedRows,
    comparing: Comparing | undefined,
    ticket: WorkerJob,
    turn: {
      readonly shapes: ShapeJob["shapes"];
      readonly context: ShapeJob["context"];
      readonly signal: AbortSignal | undefined;
      /** El plazo total, que corre desde que se abrió el pedido, y quien lo corta. */
      readonly deadline: AbortController;
      readonly timer: ReturnType<typeof setTimeout>;
      readonly cut: AbortSignal;
    },
  ): Promise<Map<string, ShapeOutcome>> {
    const { shapes, context, signal, deadline, timer, cut } = turn;
    const done = new Map<string, ShapeOutcome>();
    // Las comparaciones que iban en el tramo que corre: pueden soltarse mientras corre.
    let sent: ReadonlySet<string> = new Set();
    let lostComparing = 0;
    const restartsMax = this.#options.restartsMax ?? SHAPE_RESTARTS_MAX;
    const { deadlineMs } = this.#options;
    const skipRest = (limit: "memory" | "time", max: number) => {
      for (const [name] of shapes) {
        if (!done.has(name)) done.set(name, { ok: false, error: heavyError(limit, max, true) });
      }
    };
    let restarts = 0;
    try {
      for (;;) {
        const remaining = shapes.filter(([name]) => !done.has(name));
        if (remaining.length === 0) break;
        let fatal: AppError | undefined;
        const before = done.size;
        // La tabla de este tramo: una copia que se transfiere y que el hilo desprende al terminar.
        // La del proceso queda para el tramo siguiente o para un hilo nuevo si este cae.
        const request = new TurnRequest(() => {
          const turn = copyForTurn(packed);
          // Los otros períodos viajan solo mientras quede una forma por comparar.
          const compare = remaining.some(([name]) => comparing?.tasks.has(name))
            ? comparing
            : undefined;
          sent = new Set(compare?.tasks.keys());
          const others = compare?.tables.map(copyForTurn) ?? [];
          const message: PackedShapeJob = {
            kind: "packed",
            input: turn.packed,
            shapes: remaining,
            context,
            ...(compare === undefined
              ? {}
              : {
                  compare: {
                    datasetMeasures: compare.datasetMeasures,
                    tasks: new Map(compare.tasks),
                    others: others.map((other) => other.packed),
                  },
                }),
          };
          return {
            request: message,
            transfer: [turn.transfer, ...others.map((other) => other.transfer)],
          };
        });
        try {
          await this.#pool.run(
            request,
            (value) => {
              if (!isShapePart(value)) throw new Error("The shape worker sent something unknown");
              if (!value.ok && value.fatal === true) {
                fatal = failureOf(value.error);
                return;
              }
              if (!value.ok) {
                done.set(value.name, { ok: false, error: failureOf(value.error) });
                return;
              }
              const { result, compared } = value;
              done.set(value.name, {
                ok: true,
                result,
                ...(compared === undefined
                  ? {}
                  : {
                      compared: compared.ok
                        ? compared
                        : { ok: false, error: failureOf(compared.error) },
                    }),
              });
            },
            { job: ticket, signal: cut },
          );
        } catch (error) {
          if (signal?.aborted) throw cancelledError();
          if (deadline.signal.aborted) {
            skipRest("time", deadlineMs);
            break;
          }
          if (!(error instanceof WorkerFailed)) throw error;
          const { failure } = error;
          if (failure.kind === "crashed") {
            throw new AppError("internal", "The shape worker failed", {
              details: { reason: "shape_worker_failed" },
              cause: error,
            });
          }
          // Una forma pesada: la que iba corriendo es la primera que no entregó.
          const culprit = remaining[error.delivered];
          if (culprit === undefined) break;
          const max = failure.kind === "memory" ? this.#options.memoryMb : this.#options.stepMs;
          if (comparing !== undefined && sent.has(culprit[0])) {
            // Comparando pesa el doble: se vuelve a pedir sin comparar, y la cifra llega igual. Si
            // cae otra y otra vez, se deja de comparar lo que falta: así los hilos que un pedido
            // puede perder siguen acotados.
            lostComparing += 1;
            comparing.tasks.delete(culprit[0]);
            comparing.failed.set(culprit[0], heavyError(failure.kind, max, false));
            if (lostComparing >= restartsMax) {
              comparing.drop(() => heavyError(failure.kind, max, true));
            }
            continue;
          }
          done.set(culprit[0], { ok: false, error: heavyError(failure.kind, max, false) });
          restarts += 1;
          if (restarts >= restartsMax) {
            skipRest(failure.kind, max);
            break;
          }
          continue;
        }
        if (fatal !== undefined) throw fatal;
        // El hilo devolvió el turno: lo que falta va en otra vuelta, con su lugar de llegada. Cada
        // vuelta entrega al menos una forma (`shape-worker.ts`); si no, el hilo no cumple y es una
        // caída, no una vuelta más.
        if (done.size === before) {
          throw new AppError("internal", "The shape worker failed", {
            details: { reason: "shape_worker_failed" },
          });
        }
      }
    } finally {
      clearTimeout(timer);
      this.#pool.release(ticket);
      releasePacked(packed);
      for (const table of comparing?.tables ?? []) releasePacked(table);
    }
    uncompared(done, comparing?.failed ?? new Map());
    const ordered = new Map<string, ShapeOutcome>();
    for (const [name] of shapes) {
      const outcome = done.get(name);
      if (outcome !== undefined) ordered.set(name, outcome);
    }
    return ordered;
  }
}

let shared: ShapeRunner | undefined;

/** El grupo del proceso: se arma la primera vez que se pide una forma. */
export function shapeRunner(): ShapeRunner {
  shared ??= new ShapeRunner(shapePoolOf(getConfig()));
  return shared;
}
