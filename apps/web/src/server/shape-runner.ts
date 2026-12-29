/**
 * Applies shapes outside the process thread (ADR 0175). A shape is synchronous work that, with the
 * factory caps, can leave the process almost 4 s without serving anyone: here it runs in a fixed group
 * of `worker_threads`, with a cap on memory and time per shape.
 *
 * Threads are shared out per person (`worker-pool.ts`): a request does not keep its thread until
 * finishing if another person with fewer threads is waiting. Then the thread comes back after the
 * shape it is doing (when the slice has already taken `SHAPE_SLICE_MS`), it is that person's turn, and
 * what is left of the request goes back to the queue. Between the requests of one same person there
 * are no turns: the first goes on until it finishes. Each request has a total deadline,
 * `SHAPE_DEADLINE_MS`: past it, the shapes that are missing come out with `shape_too_heavy` and
 * `skipped: true`, and those that already came out stay.
 *
 * A request does not keep its rows: on arriving it passes them to a column table (ADR 0189), and from
 * there only the table lives in the process memory while the request is in progress, whether waiting
 * or running. The thread receives a copy of the table only when it is its turn. What the request
 * weighs (the most between `resultMemoryBytes` of its rows and its table, `packedWeight`) counts for
 * `rowsMb`, the cap of the size: the request that does not fit receives `rate_limited`
 * (`shape_rows_full`, or `shape_person_rows_full` if its person already has the half) at once, and its
 * rows are freed. One that would not fit even alone comes out with its shapes in `shape_too_heavy`
 * (`limit: "rows"`, `skipped: true`).
 *
 * The shapes that are compared (ADR 0264) also carry the results of their other periods. The
 * comparison never leaves a shape without its current data, neither of this request nor of another:
 * what the other periods weigh goes as surplus (`WorkerPool.spare`), so it rejects nobody and is the
 * first thing released when another request needs the room; and a shape that kills the thread while
 * comparing is asked for again without comparing. In those cases the shape says its comparison failed.
 *
 * What happens when something fails:
 * - A shape that goes past the memory or time cap of its thread terminates that thread and comes out
 *   as its own result with an error (`shape_too_heavy`); the other shapes of the request go on in a
 *   new thread. If `SHAPE_RESTARTS_MAX` threads fall in one same request, the shapes that are missing
 *   come out with the same error without running: that way a request of thousands of heavy shapes does
 *   not start thousands of threads.
 * - Whoever asks stops waiting (their signal): the thread is terminated and the request fails with
 *   `cancelled`.
 * - The engine fails because of something of the whole request (a zone or a language that do not
 *   exist): the request fails with that same error (`invalid_timezone`, `invalid_locale`), as in the
 *   process thread.
 * - The thread does not start, or falls because of something that is neither memory nor time: the
 *   request fails with `internal`. On a platform without threads, no shape is calculated (it does not
 *   go back to the process thread: that would stop serving everyone). A half number is never
 *   delivered.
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
 * Requests of one person waiting for a thread: the datasets of a whole page, so that a page does
 * not reject itself even though the batch route asks for all its datasets at once.
 */
export const SHAPE_QUEUE_PER_PERSON = PAGE_MAX_DATASETS;
/**
 * New requests waiting for a thread, adding up everyone: one person does not occupy more than half.
 */
export const SHAPE_QUEUE_MAX = 2 * SHAPE_QUEUE_PER_PERSON;
/** The most a new request waits for its first turn, in ms. */
export const SHAPE_WAIT_MS = 15_000;
/** The most a shape takes, in ms. */
export const SHAPE_STEP_MS = 30_000;
/**
 * The least a request works in its thread before giving it back to whoever waits, in ms. Each slice
 * sends the thread a copy of the request table (ADR 0189), much less than the clone of the rows that
 * was sent before (up to about 90 ms with 50 MiB, ADR 0175, «Medido»): with a 1 s slice, the extra
 * copy is a small part of the slice, and only when someone is waiting.
 */
export const SHAPE_SLICE_MS = 1_000;
/**
 * The most a whole request lasts, from when it arrives, in ms. Past it, the shapes that are missing
 * come out with `shape_too_heavy` (`limit: "time"`, `skipped: true`) and those that already came
 * out stay.
 */
export const SHAPE_DEADLINE_MS = 60_000;
/** Threads one same request can lose before giving the missing shapes up as heavy. */
export const SHAPE_RESTARTS_MAX = 3;

export interface ShapeRunnerOptions
  extends Pick<
    WorkerPoolOptions,
    "size" | "memoryMb" | "queueMax" | "queuePerOwnerMax" | "waitMs" | "stepMs" | "sliceMs"
  > {
  /** The most a whole request lasts, in ms. */
  readonly deadlineMs: number;
  /**
   * The most the rows of the requests in progress take up, added up, in MiB (`resultMemoryBytes`).
   */
  readonly rowsMb: number;
  /** How the thread starts: in tests, `execArgv` that hands it its already compiled file. */
  readonly workerOptions?: Pick<WorkerOptions, "execArgv"> | undefined;
  readonly restartsMax?: number | undefined;
}

/**
 * How many threads, with how much memory each and how much the rows of the requests in progress can
 * take up, according to the installation configuration: what `SHAPE_WORKERS`,
 * `SHAPE_WORKER_MEMORY_MB` and `SHAPE_ROWS_MB` say, or that of its size (`INSTALLATION_SIZE`,
 * `SIZE_MACHINES`). With that of the size, the heaviest shape with the queue full fits in the
 * memory the size leaves to the app (ADR 0175, «Tercera ronda» and «Cuarta ronda»).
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

/** What comes from the installation: it has no factory value in this file. */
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

/** What a request keeps to compare, while it compares: it can be released at any moment. */
class Comparing {
  readonly datasetMeasures: CompareJob["datasetMeasures"];
  /** The comparisons that are still asked for. */
  readonly tasks: Map<string, NonNullable<ReturnType<CompareJob["tasks"]["get"]>>>;
  /** Those that are no longer going to be asked for, and why. */
  readonly failed = new Map<string, AppError>();
  /** The rows of the other periods still to be passed to a table. */
  readonly #pending: ShapeJob["input"][];
  /** Their already built tables, in the order of `others`. */
  readonly tables: PackedRows[] = [];

  constructor(compare: CompareJob) {
    this.datasetMeasures = compare.datasetMeasures;
    this.tasks = new Map(compare.tasks);
    this.#pending = [...compare.others];
  }

  /** What the rows still to be passed to a table take up. */
  rowsBytes(): number {
    return this.#pending.reduce((sum, rows) => sum + resultMemoryBytes(rows), 0);
  }

  async pack(signal: AbortSignal): Promise<void> {
    for (let rows = this.#pending.shift(); rows !== undefined; rows = this.#pending.shift()) {
      const table = await packRowsInTurns(rows, { signal });
      // While it was being built everything may have been released.
      if (this.tasks.size === 0) releasePacked(table);
      else this.tables.push(table);
    }
  }

  /** Nothing more is compared: releases the rows and tables of the other periods. */
  drop(reason: () => AppError): void {
    for (const name of this.tasks.keys()) this.failed.set(name, reason());
    this.tasks.clear();
    this.#pending.length = 0;
    for (const table of this.tables.splice(0)) releasePacked(table);
  }
}

/**
 * The same shapes: the one that asked to be compared, is no longer asked for and did not get to be
 * compared says its comparison failed. The one that managed to come out compared stays that way.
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

/** The review of a page: each widget with data, or the cap that did not let it finish. */
export type ReviewOutcome =
  | { readonly ok: true; readonly widgets: ReadonlyMap<number, WidgetDataCheck> }
  | { readonly ok: false; readonly limit: keyof typeof HEAVY_MESSAGES; readonly max: number };

export class ShapeRunner {
  readonly #options: ShapeRunnerOptions;
  readonly #pool: WorkerPool;

  /**
   * `size`, `memoryMb` and `rowsMb` come from the installation (`shapePoolOf`): there is no factory value
   * here.
   */
  constructor(options: ShapePool & Partial<ShapeRunnerOptions>) {
    this.#options = { ...DEFAULTS, ...options };
    this.#pool = new WorkerPool({
      // As is, `new Worker(new URL(…, import.meta.url))`: that way Next builds the thread with
      // everything it imports, also in the `standalone` output (tested in ADR 0175).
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

  /** What the rows of the requests in progress take up, added up, in bytes. */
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
   * Reviews the data of the widgets of a page (ADR 0177) in the same threads as the shapes: the
   * same per-person sharing, the same turn between one widget and another and the same total
   * deadline. A half review is of no use: if it goes past a cap, it says so and delivers no part.
   * If it does not fit or gets no thread now, it fails with `rate_limited`, like a shape request.
   */
  async review(job: ReviewJob, owner: string, signal?: AbortSignal): Promise<ReviewOutcome> {
    if (signal?.aborted) throw cancelledError();
    const { deadlineMs, stepMs, memoryMb, rowsMb } = this.#options;
    let ticket: WorkerJob;
    try {
      // What copying it to the thread takes up: there are no rows to measure here.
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
        // Each turn delivers at least one widget; if not, the thread does not deliver.
        if (done.size === before) throw failed();
      }
    } finally {
      clearTimeout(timer);
      this.#pool.release(ticket);
    }
  }

  /**
   * Each shape of the job, in the order in which it was asked. `owner` is who asks (the person): the
   * group shares the threads between owners. It is cut by the signal of whoever asks (it fails with
   * `cancelled`) and the total deadline of the request (the missing shapes come out with
   * `shape_too_heavy`). If its rows do not fit now among those of the requests in progress, it fails
   * with `rate_limited` without waiting.
   *
   * The request is opened with the weight of its rows before returning the promise (that way
   * `rate_limited` comes out at once), and the rows are passed to a column table in batches that
   * yield the turn (`packRowsInTurns`, ADR 0189): the process keeps serving meanwhile. If the table
   * weighs more than the rows, the request grows to what it weighs (`grow`). From there the request
   * only keeps the table: whoever asks can release the rows as soon as they call (`runShapedQuery`
   * does not keep them while it waits), and nothing here keeps them after building it. On each
   * slice, the thread receives a copy of the table that is transferred without going through
   * structured clone and that it detaches on finishing. The total deadline runs from when the
   * request is opened: it also cuts the building.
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
      // What would not fit even alone is not built: it comes out as `shape_rows_too_big` without
      // passing to the table.
      if (rowsBytes > max) return Promise.resolve(this.#tooBig(job.shapes));
      const { shapes, context } = job;
      const opened = this.#open(owner, shapes, rowsBytes);
      if (opened instanceof Map) return Promise.resolve(opened);
      const comparing = job.compare === undefined ? undefined : new Comparing(job.compare);
      const full = () => heavyError("rows", this.#options.rowsMb, true);
      // The other periods go as surplus: if they do not fit, or when another needs the room, they
      // are released.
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
      // No function from here on names `job`: what waits does not keep the rows.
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
            // The tables can weigh more than their rows.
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
   * Raises the weight of the request to what it weighs with its table. If it would not fit even
   * alone, returns the map in which each shape says so; if it does not fit now, throws
   * `rate_limited`. If it fits, returns nothing.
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
   * Opens the job with its weight. If it would not fit even alone, no shape runs and each one says
   * so (it is the map it returns). The rest (does not fit now) is `rate_limited` for whoever asks.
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

  /** A request whose rows would not fit even alone: no shape runs, and each one says so. */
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
      /** The total deadline, which runs from when the request was opened, and who cuts it. */
      readonly deadline: AbortController;
      readonly timer: ReturnType<typeof setTimeout>;
      readonly cut: AbortSignal;
    },
  ): Promise<Map<string, ShapeOutcome>> {
    const { shapes, context, signal, deadline, timer, cut } = turn;
    const done = new Map<string, ShapeOutcome>();
    // The comparisons that went in the running slice: they can be released while it runs.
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
        // The table of this slice: a copy that is transferred and that the thread detaches on
        // finishing. That of the process stays for the next slice or for a new thread if this one
        // falls.
        const request = new TurnRequest(() => {
          const turn = copyForTurn(packed);
          // The other periods travel only while there is a shape left to compare.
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
          // A heavy shape: the one that was running is the first it did not deliver.
          const culprit = remaining[error.delivered];
          if (culprit === undefined) break;
          const max = failure.kind === "memory" ? this.#options.memoryMb : this.#options.stepMs;
          if (comparing !== undefined && sent.has(culprit[0])) {
            // Comparing weighs double: it is asked for again without comparing, and the figure
            // arrives all the same. If it falls again and again, what is left stops being compared:
            // that way the threads a request can lose stay bounded.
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
        // The thread gave back the turn: what is left goes on another turn, with its arrival place.
        // Each turn delivers at least one shape (`shape-worker.ts`); if not, the thread does not
        // deliver and it is a crash, not one more turn.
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

/** The process group: it is built the first time a shape is asked for. */
export function shapeRunner(): ShapeRunner {
  shared ??= new ShapeRunner(shapePoolOf(getConfig()));
  return shared;
}
