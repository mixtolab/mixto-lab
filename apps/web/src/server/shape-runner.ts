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
 * `SHAPE_DEADLINE_MS` from its first turn: past it, the shapes that are missing come out with
 * `shape_too_heavy` and `skipped: true`, and those that already came out stay.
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
 * Whoever knows how to bring its rows again does not have to fail (`inTurn`, ADR 0309): it releases
 * them, waits for room for what they weighed, and brings them with that room already reserved. That
 * is how the datasets of a page wait for each other. The wait behind work of the same person has no
 * deadline of its own, neither for room nor for a thread: that work has its own, and each request
 * counts `SHAPE_DEADLINE_MS` from its first turn.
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
  RoomFull,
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
/** The most a new request waits for its first turn while its person has none running, in ms. */
export const SHAPE_WAIT_MS = 15_000;
/**
 * The most a request waits for room for its rows while its person has none in progress, in ms
 * (`inTurn`). What takes up the room is others' work, and each one lasts at most
 * `SHAPE_DEADLINE_MS` once it runs.
 */
export const SHAPE_ROOM_WAIT_MS = 60_000;
/** How long smaller requests pass ahead of one that waits for room, in ms. */
export const SHAPE_ROOM_PATIENCE_MS = 5_000;
/**
 * How many times one same request brings its rows before giving up. Two are enough if what it brings
 * weighs the same both times; the others are for a result that grows meanwhile, or that is made of
 * several requests.
 */
export const SHAPE_ATTEMPTS_MAX = 5;
/** How many results it is remembered what they weighed (`expectedWeight`). */
const WEIGHTS_MAX = 500;
/** A result is remembered if it takes up at least this part of `rowsMb`: the others always fit. */
const HEAVY_PART = 1 / 8;
/** The most a shape takes, in ms. */
export const SHAPE_STEP_MS = 30_000;
/**
 * The least a request works in its thread before giving it back to whoever waits, in ms. Each slice
 * sends the thread a copy of the request table (ADR 0189), much less than the clone of the rows that
 * was sent before (up to about 90 ms with 50 MiB, ADR 0175, «Measured»): with a 1 s slice, the extra
 * copy is a small part of the slice, and only when someone is waiting.
 */
export const SHAPE_SLICE_MS = 1_000;
/**
 * The most a whole request lasts, from its first turn, in ms. Past it, the shapes that are missing
 * come out with `shape_too_heavy` (`limit: "time"`, `skipped: true`) and those that already came
 * out stay.
 */
export const SHAPE_DEADLINE_MS = 60_000;
/** Threads one same request can lose before giving the missing shapes up as heavy. */
export const SHAPE_RESTARTS_MAX = 3;

export interface ShapeRunnerOptions
  extends Pick<
    WorkerPoolOptions,
    | "size"
    | "memoryMb"
    | "queueMax"
    | "queuePerOwnerMax"
    | "waitMs"
    | "stepMs"
    | "sliceMs"
    | "roomWaitMs"
    | "roomPatienceMs"
  > {
  /** The most a whole request lasts, from its first turn, in ms. */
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
 * memory the size leaves to the app (ADR 0175, «Third round» and «Fourth round»).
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
  roomWaitMs: SHAPE_ROOM_WAIT_MS,
  roomPatienceMs: SHAPE_ROOM_PATIENCE_MS,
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

/** Who asks for a turn (`ShapeRunner.inTurn`). */
export interface ShapeTurn {
  readonly owner: string;
  /** What the result is called to remember what it weighs; without it, it is not remembered. */
  readonly key?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

/**
 * One attempt of `ShapeRunner.inTurn`: with it, its requests use the room it waited for. They run one
 * after another, as those of one attempt do; at once, their weights add up.
 */
export class ShapePlace {
  /** The room it waited for; the first attempt has none, and each request opens its own. */
  readonly ticket: WorkerJob | undefined;
  /** What its requests in progress take up of that room. */
  used = 0;
  /** The most they took up at once. */
  most = 0;
  constructor(ticket: WorkerJob | undefined) {
    this.ticket = ticket;
  }
}

/** The room of one request: its job in the group, and what it takes up of its place. */
interface Room {
  readonly job: WorkerJob;
  readonly place: ShapePlace | undefined;
  bytes: number;
}

/** The total deadline of a request: it runs from `start`, and starting it again restarts it. */
class Deadline {
  readonly #ms: number;
  readonly #abort = new AbortController();
  #timer: NodeJS.Timeout | undefined;
  constructor(ms: number) {
    this.#ms = ms;
  }
  get signal(): AbortSignal {
    return this.#abort.signal;
  }
  start(): void {
    this.stop();
    this.#timer = setTimeout(() => this.#abort.abort(), this.#ms);
  }
  stop(): void {
    clearTimeout(this.#timer);
  }
}

/** The review of a page: each widget with data, or the cap that did not let it finish. */
export type ReviewOutcome =
  | { readonly ok: true; readonly widgets: ReadonlyMap<number, WidgetDataCheck> }
  | { readonly ok: false; readonly limit: keyof typeof HEAVY_MESSAGES; readonly max: number };

export class ShapeRunner {
  readonly #options: ShapeRunnerOptions;
  readonly #pool: WorkerPool;
  /** What each heavy result weighed the last time, the most recent at the end. */
  readonly #weights = new Map<string, number>();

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
      bytesMax: this.#bytesMax,
      roomWaitMs: this.#options.roomWaitMs,
      roomPatienceMs: this.#options.roomPatienceMs,
    });
  }

  get #bytesMax(): number {
    return this.#options.rowsMb * 1024 * 1024;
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
   * What the result with that name weighed the last time, in bytes, or 0 if it is not known or was
   * light. It is only a hint, to not ask at once for what will not fit together.
   */
  expectedWeight(key: string): number {
    return this.#weights.get(key) ?? 0;
  }

  /** Whether one same person can have both weights in progress at once (`WorkerPool.open`). */
  fitTogether(inProgress: number, weight: number): boolean {
    const max = this.#bytesMax;
    return inProgress === 0 || (inProgress * 2 < max && inProgress + weight <= max);
  }

  #remember(key: string, weight: number): void {
    this.#weights.delete(key);
    if (weight < this.#bytesMax * HEAVY_PART) return;
    this.#weights.set(key, weight);
    const [oldest] = this.#weights.keys();
    if (this.#weights.size > WEIGHTS_MAX && oldest !== undefined) this.#weights.delete(oldest);
  }

  /**
   * Brings rows and applies shapes to them (`attempt`), waiting for its turn if they do not fit among
   * those of the requests in progress (ADR 0309). The first time it brings them without asking: what
   * they weigh is not known until they are here. If they do not fit, `run` rejects them, `attempt`
   * ends and its rows are freed; then it waits for that room, which is reserved for it before
   * bringing them again. Nothing waits with its rows in hand.
   *
   * `attempt` passes its `place` to each `run`, one after another, and does not keep the rows. It can
   * run more than once: it cannot leave anything done halfway. It fails like `attempt`; and with
   * `rate_limited` if the room does not come (`SHAPE_ROOM_WAIT_MS`).
   */
  async inTurn<T>(
    { owner, key, signal }: ShapeTurn,
    attempt: (place: ShapePlace) => Promise<T>,
  ): Promise<T> {
    let needed = 0;
    for (let left = SHAPE_ATTEMPTS_MAX - 1; ; left -= 1) {
      const ticket = needed === 0 ? undefined : await this.#pool.enter(owner, needed, signal);
      const place = new ShapePlace(ticket);
      try {
        const result = await attempt(place);
        if (key !== undefined) this.#remember(key, place.most);
        return result;
      } catch (error) {
        if (!(error instanceof RoomFull) || left === 0) throw error;
        needed = Math.max(needed, place.most, error.needed);
      } finally {
        if (ticket !== undefined) this.#pool.release(ticket);
      }
    }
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
   * with `rate_limited` without waiting: whoever can bring them again asks inside `inTurn`, and
   * passes its `place`.
   *
   * The request is opened with the weight of its rows before returning the promise (that way
   * `rate_limited` comes out at once), and the rows are passed to a column table in batches that
   * yield the turn (`packRowsInTurns`, ADR 0189): the process keeps serving meanwhile. If the table
   * weighs more than the rows, the request grows to what it weighs (`grow`). From there the request
   * only keeps the table: whoever asks can release the rows as soon as they call (`runShapedQuery`
   * does not keep them while it waits), and nothing here keeps them after building it. On each
   * slice, the thread receives a copy of the table that is transferred without going through
   * structured clone and that it detaches on finishing. The total deadline cuts the building, and
   * starts again with the first turn: what it waits for a thread does not count, because the group
   * already bounds it (`waitMs`, and the deadline of whoever goes ahead).
   */
  run(
    job: ShapeJob,
    owner: string,
    signal?: AbortSignal | undefined,
    place?: ShapePlace | undefined,
  ): Promise<Map<string, ShapeOutcome>> {
    try {
      if (signal?.aborted) throw cancelledError();
      const rowsBytes = resultMemoryBytes(job.input);
      // What would not fit even alone is not built: it comes out as `shape_rows_too_big` without
      // passing to the table.
      if (rowsBytes > this.#bytesMax) return Promise.resolve(this.#tooBig(job.shapes));
      const { shapes, context } = job;
      const opened = this.#open(owner, shapes, rowsBytes, place);
      if (opened instanceof Map) return Promise.resolve(opened);
      const comparing = job.compare === undefined ? undefined : new Comparing(job.compare);
      const full = () => heavyError("rows", this.#options.rowsMb, true);
      // The other periods go as surplus: if they do not fit, or when another needs the room, they
      // are released.
      const spare = (bytes: number) => {
        if (comparing === undefined || comparing.tasks.size === 0) return;
        const drop = () => comparing.drop(full);
        if (!this.#pool.spare(opened.job, bytes, drop)) {
          drop();
          this.#pool.spare(opened.job, 0, drop);
        }
      };
      spare(comparing?.rowsBytes() ?? 0);
      const { deadlineMs } = this.#options;
      const deadline = new Deadline(deadlineMs);
      deadline.start();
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
            deadline.stop();
            this.#release(opened);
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
          deadline.stop();
          const turn = { shapes, context, signal, deadline, cut };
          return this.#runPacked(packed, comparing, opened, turn);
        },
        (error: unknown) => {
          deadline.stop();
          this.#release(opened);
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
    room: Room,
    shapes: ShapeJob["shapes"],
    bytes: number,
  ): Map<string, ShapeOutcome> | undefined {
    const more = bytes - room.bytes;
    if (more <= 0) return undefined;
    try {
      const { place } = room;
      if (place?.ticket === undefined) this.#pool.grow(room.job, bytes);
      else this.#pool.grow(place.ticket, place.used + more);
      this.#count(room, more);
      return undefined;
    } catch (error) {
      if (!(error instanceof AppError) || error.details.reason !== "shape_rows_too_big")
        throw error;
      return this.#tooBig(shapes);
    }
  }

  /** Notes what a request takes up, in its place too. */
  #count(room: Room, bytes: number): void {
    room.bytes += bytes;
    const { place } = room;
    if (place === undefined) return;
    place.used += bytes;
    place.most = Math.max(place.most, place.used);
  }

  /** Ends a request: its weight stops counting, unless it is of the room its attempt waited for. */
  #release(room: Room): void {
    this.#pool.release(room.job);
    if (room.place !== undefined) room.place.used -= room.bytes;
    room.bytes = 0;
  }

  /**
   * Opens the job with its weight, or without it if it fits in the room its attempt waited for. If it
   * would not fit even alone, no shape runs and each one says
   * so (it is the map it returns). The rest (does not fit now) is `rate_limited` for whoever asks.
   */
  #open(
    owner: string,
    shapes: ShapeJob["shapes"],
    bytes: number,
    place: ShapePlace | undefined,
  ): Room | Map<string, ShapeOutcome> {
    try {
      const ticket = place?.ticket;
      if (ticket !== undefined) this.#pool.grow(ticket, (place?.used ?? 0) + bytes);
      const room = {
        job: this.#pool.open(owner, ticket === undefined ? bytes : 0),
        place,
        bytes: 0,
      };
      this.#count(room, bytes);
      return room;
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
    room: Room,
    turn: {
      readonly shapes: ShapeJob["shapes"];
      readonly context: ShapeJob["context"];
      readonly signal: AbortSignal | undefined;
      /** The total deadline, which starts with the first turn, and who cuts it. */
      readonly deadline: Deadline;
      readonly cut: AbortSignal;
    },
  ): Promise<Map<string, ShapeOutcome>> {
    const { shapes, context, signal, deadline, cut } = turn;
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
    let turns = 0;
    const onTurn = () => {
      if (turns === 0) deadline.start();
      turns += 1;
    };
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
            { job: room.job, signal: cut, ownTurn: true, onTurn },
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
      deadline.stop();
      this.#release(room);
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
