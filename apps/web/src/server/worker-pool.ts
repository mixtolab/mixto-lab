/**
 * A fixed group of threads (`worker_threads`) for work that spends a lot of processor (ADR 0175).
 *
 * The sharing (that of ADR 0114 for queries, here inside the group):
 * - Each job has an owner (the person who asks). The thread that is freed goes to the waiting job
 *   whose owner has fewer busy threads; if they tie, to the owner who has gone longest without
 *   receiving a thread (the one who never received, first) and, among the jobs of one same owner, to
 *   the one that arrived first (a job that continues keeps its arrival place). Arrival order does
 *   not break ties between owners: with a single thread, all have zero busy each time it is freed,
 *   and the jobs one person already had in the queue would pass before that of another, one per
 *   slice.
 * - A job does not keep the thread until finishing if someone of another owner with fewer threads is
 *   waiting: the group asks it for the turn and the thread gives it back as soon as it finishes the
 *   part it is doing, if it has already taken `sliceMs` in that slice (`serveJobs`,
 *   `worker-serve.ts`). Whoever asked goes on with what is left on another turn, in the queue. What
 *   is given back is the turn, not the result: what the thread already delivered stays delivered and
 *   what is left is calculated the same on the following turn. Between the jobs of one same owner
 *   there are no turns: the one that has the thread goes on until it finishes (taking turns would
 *   only copy the request again and delay everyone).
 * - An owner has at most `queuePerOwnerMax` jobs waiting: it does not leave the queue without room
 *   for the others.
 * - Each job weighs what its request takes up in the process memory (`open`), and it weighs it from
 *   when it gets in until whoever asks closes it (`release`), whether waiting or running: the
 *   request lives in the process all that time, and is copied to the thread only when it is its turn
 *   (`#execute`), not on waiting. The open jobs weigh at most `bytesMax`, added up, and an owner
 *   does not open a new one if they already have the half: a person does not leave the memory
 *   without room for others.
 * - Whoever has nothing in memory yet can wait for room (`enter`, ADR 0309): it gets in as soon as
 *   its weight fits. First the owner with less weight open; if they tie, the one who has gone
 *   longest without getting in; and among those of one same owner, the one that arrived first. The
 *   one that fits passes ahead of one that does not, until that one has waited `roomPatienceMs`:
 *   from then on nobody passes ahead of it, so many small ones do not leave a big one out forever.
 *
 * Who cuts each wait, and in how long:
 * - A new job waiting for its turn: whoever asked (their signal) or, at most, `waitMs`. With
 *   `ownTurn`, the time its owner has another job of theirs running does not count: waiting behind
 *   one's own work is one's turn, not a full machine.
 * - One waiting for room (`enter`): whoever asked or, at most, `roomWaitMs` without its owner having
 *   any weight open.
 * - A job that continues (one opened with `open` that already had a thread): its signal, which is
 *   mandatory. Whoever continues a job puts its total deadline on it (`shape-runner.ts`).
 * - A job that runs: whoever asked (their signal, and the thread is terminated) or, if the thread
 *   delivers nothing in `stepMs`, the group (the thread is terminated and the job fails). Each part
 *   the thread delivers restarts that deadline; the sum is bounded by the total deadline of whoever
 *   asks.
 * - The memory of each thread is bounded by `memoryMb` (`resourceLimits`): on going past it, V8
 *   terminates the thread and the process finds out only through an error. So that it holds even if
 *   the process started with its own maximum, see `worker-heap.ts`.
 *
 * Caps: at most `size` live threads, counting those being terminated (a new one is not started until
 * the old one left). With `queueMax` new jobs waiting, the next one fails at once with
 * `rate_limited`, and the same with `queuePerOwnerMax` of the same owner: nothing is lost, whoever
 * asks can retry. A job that continues does not go through those caps (it already had a place); what
 * bounds how many there are is the bytes: the open jobs, new or continuing, weigh at most
 * `bytesMax`. The one that does not fit fails on opening with `rate_limited` (`shape_rows_full`, or
 * `shape_person_rows_full` if it is its owner who has the half), and the one that weighs more than
 * `bytesMax` alone, with `validation_failed` (`shape_rows_too_big`): it would never fit. A thread
 * that ends (because of deadline, memory, cancellation or failure) is not reused: the place is left
 * free and the next job starts a clean one.
 *
 * The group does not know what job it does: each thread file talks to `serveJobs`
 * (`worker-serve.ts`). This file does not import the engine.
 */
import type { ResourceLimits, Worker } from "node:worker_threads";
import { AppError } from "@mixto/core";
import { honorThreadMemoryLimits } from "./worker-heap";

export interface WorkerPoolOptions {
  /**
   * Starts a thread with those limits. Whoever passes it writes
   * `new Worker(new URL("./hilo", import.meta.url), …)` as is: that way the app bundler builds the thread
   * file with what it imports.
   */
  readonly spawn: (limits: ResourceLimits) => Worker;
  /** How many live threads at most, counting those being terminated. */
  readonly size: number;
  /** Memory cap of each thread, in MiB (V8's old one). */
  readonly memoryMb: number;
  /** How many new jobs wait for their turn at most, adding up all the owners. */
  readonly queueMax: number;
  /** How many jobs of one same owner wait for their turn at most. */
  readonly queuePerOwnerMax: number;
  /** The most a new job waits for its turn, in ms. */
  readonly waitMs: number;
  /** The most that passes without the thread delivering something, in ms. */
  readonly stepMs: number;
  /** The least a thread works in a slice before giving back the turn to whoever waits, in ms. */
  readonly sliceMs: number;
  /** The most the open jobs (`open`) weigh, added up, in bytes. */
  readonly bytesMax: number;
  /** The most one waits for room (`enter`) while its owner has no weight open, in ms. */
  readonly roomWaitMs: number;
  /** How long others that fit pass ahead of one waiting for room, in ms. */
  readonly roomPatienceMs: number;
}

/**
 * An open job (`WorkerPool.open`): its owner, its weight and its arrival place. It holds for all
 * the turns of the job, and whoever opened it closes it (`WorkerPool.release`) when it finishes.
 */
export interface WorkerJob {
  readonly owner: string;
  readonly bytes: number;
}

export type WorkerRunOptions = {
  /** The time its owner has another job running does not count for `waitMs`. */
  readonly ownTurn?: boolean | undefined;
  /** It is given a thread: on each turn. */
  readonly onTurn?: (() => void) | undefined;
} & (
  | {
      /**
       * Whose the job is: the sharing looks at how many threads each owner has. A job of a single
       * turn and without weight: the group opens and closes it on its own.
       */
      readonly owner: string;
      readonly signal?: AbortSignal | undefined;
    }
  | {
      /**
       * A job opened with `open`. The first turn is new; the following ones continue what the
       * thread left on giving back the turn: they do not go through the queue caps or `waitMs`, and
       * they keep their arrival place among the jobs of their owner.
       */
      readonly job: WorkerJob;
      /**
       * Whoever continues a job does not go through `waitMs`: their signal is what cuts the wait.
       */
      readonly signal: AbortSignal;
    }
);

/**
 * There is no room now for the weight of a job. `needed` is what it asked for: whoever releases its
 * data can wait for that much with `WorkerPool.enter`.
 */
export class RoomFull extends AppError {
  readonly needed: number;
  constructor(
    reason: "shape_rows_full" | "shape_person_rows_full",
    needed: number,
    details: { readonly max: number; readonly waitMs?: number },
  ) {
    super(
      "rate_limited",
      reason === "shape_rows_full"
        ? "The shape jobs in progress fill the shape memory"
        : "This person has too many shape jobs in progress",
      { details: { reason, ...details } },
    );
    this.needed = needed;
  }
}

/** Why a thread ended without finishing its job. */
export type WorkerFailure =
  | { readonly kind: "memory" }
  | { readonly kind: "time" }
  | { readonly kind: "crashed"; readonly message: string };

export class WorkerFailed extends Error {
  readonly failure: WorkerFailure;
  /** How many parts it managed to deliver before falling. */
  readonly delivered: number;
  constructor(failure: WorkerFailure, delivered: number) {
    super(`The worker ended: ${failure.kind}`);
    this.name = "WorkerFailed";
    this.failure = failure;
    this.delivered = delivered;
  }
}

/** What the group sends the thread: the job and the flag with which it asks it for the turn. */
/**
 * A request that is built only when it is its turn on a thread, on each slice (`#execute`): what
 * `build` returns travels with its `transfer` in the transfer list, without being copied, and the
 * thread detaches them on finishing the slice (`serveJobs`), so its memory is released at once (ADR
 * 0189, second round). If the thread falls, they die with it. Whoever asks keeps their own for the
 * next slice: `build` builds that of one slice, it does not take it from whoever asks. If it does
 * not get to be sent, the group detaches what was built.
 */
export class TurnRequest {
  readonly build: () => { readonly request: unknown; readonly transfer: readonly ArrayBuffer[] };
  constructor(build: TurnRequest["build"]) {
    this.build = build;
  }
}

/** Releases at once the memory of a buffer that did not get to be transferred. */
const detach = (buffer: ArrayBuffer): void => {
  if (!buffer.detached) buffer.transfer(0);
};

export interface WorkerEnvelope {
  readonly request: unknown;
  /** What was transferred with the request: the thread detaches it on finishing the slice. */
  readonly transferred: readonly ArrayBuffer[];
  /** An `Int32Array` over this: 1 means «someone is waiting, give back the turn». */
  readonly turn: SharedArrayBuffer;
  readonly sliceMs: number;
}

/** What the thread sends the group. */
export type WorkerMessage =
  | { readonly t: "part"; readonly value: unknown }
  | { readonly t: "done" }
  | { readonly t: "fail"; readonly message: string };

export interface WorkerPoolStats {
  /** Live threads, also those being terminated. Never more than `size`. */
  readonly live: number;
  readonly busy: number;
  readonly queued: number;
}

interface Slot {
  readonly worker: Worker;
  readonly turnBuffer: SharedArrayBuffer;
  readonly turn: Int32Array;
  /** Whose the running job is; `undefined` if it is free. */
  owner: string | undefined;
  /**
   * When the running slice started (to ask first for the turn from the one that has had it
   * longest).
   */
  since: number;
  exited: boolean;
}

class OpenJob implements WorkerJob {
  readonly owner: string;
  /** What it weighs; it only goes up (`grow`). */
  bytes: number;
  /** What it has in surplus (`spare`), and who is told when it is taken away. */
  spare = 0;
  evict: (() => void) | undefined;
  /** Its arrival place: it keeps it on all its turns. */
  readonly seq: number;
  /** It already had a thread: what follows does not go through the queue caps. */
  started = false;
  /** It has a turn in progress: a job does not ask for two at once. */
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
  /** Its deadline starts again: a job of its same owner just left a thread. */
  readonly restart: () => void;
}

/** Someone waiting for room (`enter`): it has nothing in memory yet. */
interface Entrant {
  readonly owner: string;
  readonly bytes: number;
  readonly seq: number;
  readonly since: number;
  readonly grant: (job: OpenJob) => void;
  readonly refuse: (error: unknown) => void;
  /** Its deadline starts again: its owner just released weight. */
  readonly restart: () => void;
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
  /**
   * Threads that already left the group and have not ended yet: they count as live until they leave.
   */
  readonly #retiring = new Set<Worker>();
  readonly #queue: Waiter[] = [];
  #seq = 0;
  /**
   * When each owner received a thread, in order (`#grants` grows on each delivery): the tie-break
   * of `#next`. It only keeps whoever serves to break ties (`#forget`): it does not grow with each
   * person who once asked.
   */
  readonly #served = new Map<string, number>();
  #grants = 0;
  /**
   * The open jobs, and how much they weigh all together and per owner (without the owners at zero).
   */
  readonly #open = new Set<OpenJob>();
  #reserved = 0;
  /**
   * Everyone's surplus (`spare`): it fits together with `#reserved` and is the first thing taken
   * away.
   */
  #spared = 0;
  readonly #reservedBy = new Map<string, number>();
  /** Those waiting for room, in arrival order. */
  readonly #entrants: Entrant[] = [];
  /**
   * When each owner got in, in order (`#entries` grows on each one): the tie-break between those who
   * wait. It only keeps the owners who have weight open or are waiting.
   */
  readonly #entered = new Map<string, number>();
  #entries = 0;

  constructor(options: WorkerPoolOptions) {
    this.#options = options;
  }

  stats(): WorkerPoolStats {
    let busy = 0;
    for (const slot of this.#slots) if (slot.owner !== undefined) busy += 1;
    return { live: this.#live(), busy, queued: this.#queue.length };
  }

  /** What the open jobs weigh, added up, in bytes. Never more than `bytesMax`. */
  reservedBytes(): number {
    return this.#reserved + this.#spared;
  }

  /**
   * Opens a job of `bytes`: from now and until `release`, that weight counts for `bytesMax`. Throws
   * `RoomFull` (`rate_limited`) if it does not fit now (`shape_rows_full`), or if its owner already
   * has the half open (`shape_person_rows_full`): what it asks is already in the process memory, and
   * waiting does not free it; rejecting it does. Whoever releases it can wait with `enter`. Throws
   * `validation_failed` (`shape_rows_too_big`) if it weighs more than `bytesMax` alone. It waits for
   * nothing: it decides at once.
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
    const lacks =
      this.#lacks(owner, bytes) ??
      (bytes > 0 && this.#entrants.some((entrant) => this.#holdsDoor(entrant))
        ? "shape_rows_full"
        : undefined);
    if (lacks !== undefined) throw new RoomFull(lacks, bytes, { max: maxMb });
    return this.#place(owner, bytes);
  }

  /** Why a new job of `bytes` does not get in now, or nothing if it fits. */
  #lacks(owner: string, bytes: number): "shape_rows_full" | "shape_person_rows_full" | undefined {
    const max = this.#options.bytesMax;
    if (this.#reserved + bytes > max) return "shape_rows_full";
    // The half is looked at before adding the new one: the first job of an owner gets in even if it
    // weighs more than the half (if not, a big one would never get in), and an owner does not add
    // another if they already have it.
    if (bytes > 0 && this.#weightOf(owner) * 2 >= max) return "shape_person_rows_full";
    return undefined;
  }

  #weightOf(owner: string): number {
    return this.#reservedBy.get(owner) ?? 0;
  }

  /** Adds an open job that is already known to fit. */
  #place(owner: string, bytes: number): OpenJob {
    const job = new OpenJob(owner, bytes, this.#seq++);
    this.#open.add(job);
    this.#reserved += bytes;
    if (bytes > 0) {
      this.#reservedBy.set(owner, this.#weightOf(owner) + bytes);
      this.#entered.set(owner, ++this.#entries);
    }
    this.#makeRoom();
    return job;
  }

  /**
   * Opens a job of `bytes` as soon as it fits: now, or when those in progress leave room. It is for
   * whoever has nothing in memory yet (or released it): waiting with the data in hand would not free
   * anything, and that is why `open` does not wait. Its weight counts from when it gets in, before
   * the data arrives: what it was told fits is still true when it brings it.
   *
   * It fails like `open` if it weighs more than `bytesMax` alone, with `rate_limited` if there are too
   * many waiting or if `roomWaitMs` go by without its owner having any weight open, and with
   * `cancelled` if whoever asks stops waiting. Behind work of its same owner it waits for as long as
   * that work lasts, which has its own deadline.
   */
  enter(owner: string, bytes: number, signal?: AbortSignal): Promise<WorkerJob> {
    if (signal?.aborted) return Promise.reject(cancelled());
    let full: RoomFull;
    try {
      return Promise.resolve(this.#admit(owner, bytes));
    } catch (error) {
      if (!(error instanceof RoomFull)) return Promise.reject(error);
      full = error;
    }
    const mine = this.#entrants.filter((entrant) => entrant.owner === owner).length;
    const refused = this.#queueFull(this.#entrants.length, mine);
    if (refused !== undefined) return Promise.reject(refused);
    const { roomWaitMs } = this.#options;
    return new Promise<WorkerJob>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const leave = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        const at = this.#entrants.indexOf(entrant);
        if (at >= 0) this.#entrants.splice(at, 1);
      };
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(expire, roomWaitMs);
      };
      const refuse = (error: unknown) => {
        leave();
        reject(error);
        this.#forgetEntry(owner);
        // It may have been holding the door for others that do fit.
        this.#letIn();
      };
      const expire = () => {
        if (this.#weightOf(owner) > 0) arm();
        else {
          const reason =
            full.details.reason === "shape_person_rows_full"
              ? full.details.reason
              : "shape_rows_full";
          refuse(
            new RoomFull(reason, bytes, {
              max: Math.floor(this.#options.bytesMax / MIB),
              waitMs: roomWaitMs,
            }),
          );
        }
      };
      const onAbort = () => refuse(cancelled());
      const entrant: Entrant = {
        owner,
        bytes,
        seq: this.#seq++,
        since: performance.now(),
        grant: (job) => {
          leave();
          resolve(job);
        },
        refuse,
        restart: arm,
      };
      arm();
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#entrants.push(entrant);
    });
  }

  /**
   * Whether nobody passes ahead of one that waits: it has waited long, and it is the others who do
   * not leave it room. Behind work of its same owner it holds nobody: it has its share already.
   */
  #holdsDoor({ owner, bytes, since }: Entrant): boolean {
    const own = this.#weightOf(owner);
    const max = this.#options.bytesMax;
    if (own + bytes > max || own * 2 >= max) return false;
    return performance.now() - since >= this.#options.roomPatienceMs;
  }

  /** Lets in, in order, all those waiting for room that now fit. */
  #letIn(): void {
    for (;;) {
      const next = this.#nextIn();
      if (next === undefined) return;
      next.grant(this.#place(next.owner, next.bytes));
    }
  }

  #nextIn(): Entrant | undefined {
    const line = this.#entrants
      .map((entrant) => ({
        entrant,
        weight: this.#weightOf(entrant.owner),
        entered: this.#entered.get(entrant.owner) ?? 0,
      }))
      .sort(
        (a, b) => a.weight - b.weight || a.entered - b.entered || a.entrant.seq - b.entrant.seq,
      );
    for (const { entrant } of line) {
      if (this.#lacks(entrant.owner, entrant.bytes) === undefined) return entrant;
      if (this.#holdsDoor(entrant)) return undefined;
    }
    return undefined;
  }

  /** Forgets when an owner got in, if they no longer have weight open or wait for room. */
  #forgetEntry(owner: string): void {
    if (this.#reservedBy.has(owner)) return;
    if (this.#entrants.some((entrant) => entrant.owner === owner)) return;
    this.#entered.delete(owner);
  }

  /**
   * Raises the weight of an open job to `bytes`: what it keeps turned out to weigh more than what was
   * counted on opening it (the table of a shape request, ADR 0189). If it already weighs that or more,
   * it does nothing. It decides at once, like `open`: throws `shape_rows_too_big` if it would go past
   * `bytesMax` alone and `shape_rows_full` if it does not fit now, and in both cases the job stays
   * open with its previous weight. The per-owner half rule is not looked at: it is not one more job,
   * it is the same one.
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
      throw new RoomFull("shape_rows_full", bytes, { max: maxMb });
    }
    job.bytes = bytes;
    this.#reserved += more;
    this.#reservedBy.set(job.owner, this.#weightOf(job.owner) + more);
    this.#makeRoom();
  }

  /**
   * Lets an open job also keep `bytes` of surplus: what helps but is not needed to answer (the other
   * periods of a comparison, ADR 0264). Only if they fit now; if not, returns `false` and changes
   * nothing. The surplus rejects nobody: `open` and `grow` decide without counting it, and when they
   * need that room they take it away and warn with `evict`, which releases that data at once. Calling
   * again changes how much it is; with 0 there is no longer any surplus.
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

  /** Takes away the surplus, the newest first, until everything fits again in `bytesMax`. */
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

  /** Closes an open job: its weight stops counting. Closing it twice does nothing. */
  release(job: WorkerJob): void {
    if (!(job instanceof OpenJob) || job.closed || !this.#open.has(job)) return;
    job.closed = true;
    this.#open.delete(job);
    this.#reserved -= job.bytes;
    this.#spared -= job.spare;
    job.spare = 0;
    job.evict = undefined;
    if (job.bytes === 0) return;
    const left = this.#weightOf(job.owner) - job.bytes;
    if (left > 0) this.#reservedBy.set(job.owner, left);
    else this.#reservedBy.delete(job.owner);
    for (const entrant of this.#entrants) if (entrant.owner === job.owner) entrant.restart();
    this.#letIn();
    this.#forgetEntry(job.owner);
  }

  /**
   * Runs a job: sends `request` to a thread and delivers each part to `onPart` in the order the
   * thread produces them. It ends when the thread says it finished, which may be before delivering
   * everything if it gave back the turn: whoever asks knows how much is left and asks for it again
   * with the same `job`. Throws `WorkerFailed` if the thread falls, and an `AppError` if the job did
   * not get to start (queue full, long wait) or was cancelled.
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
      await this.#turn(job, request, onPart, options);
      return;
    }
    const job = this.#admit(options.owner, 0);
    try {
      await this.#turn(job, request, onPart, options);
    } finally {
      this.release(job);
    }
  }

  async #turn(
    job: OpenJob,
    request: unknown,
    onPart: (value: unknown) => void,
    { signal, ownTurn = false, onTurn }: WorkerRunOptions,
  ): Promise<void> {
    job.turning = true;
    try {
      const slot = await this.#take(job, signal, ownTurn);
      job.started = true;
      try {
        // The signal may have been cut between the thread being given and now: nothing is sent to
        // it.
        if (signal?.aborted) throw cancelled();
        onTurn?.();
        await this.#execute(slot, request, onPart, signal);
      } finally {
        // A thread that no longer serves (it ended, fell or we cut it) leaves its place when it
        // exits.
        if (this.#slots.has(slot)) slot.owner = undefined;
        for (const waiter of this.#queue) if (waiter.owner === job.owner) waiter.restart();
        this.#dispatch();
      }
    } finally {
      job.turning = false;
    }
  }

  /** Terminates all the threads and rejects what waits. Tests and process shutdown. */
  async close(): Promise<void> {
    this.#served.clear();
    this.#open.clear();
    this.#reserved = 0;
    this.#spared = 0;
    this.#reservedBy.clear();
    this.#entered.clear();
    const waiting = [...this.#queue.splice(0), ...this.#entrants.splice(0)];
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
    // Free, it does not hold the process; busy, it does (see `#execute`).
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
    // A free thread that falls leaves the group; without an `error` listener, the failure would
    // bring down the process.
    worker.on("error", () => undefined);
    worker.on("exit", () => {
      slot.exited = true;
      this.#slots.delete(slot);
      this.#dispatch();
    });
    return slot;
  }

  /** Gives the thread to a job. What ran there already ended: the flag goes back to zero. */
  #assign(slot: Slot, owner: string): Slot {
    this.#served.set(owner, ++this.#grants);
    slot.owner = owner;
    slot.since = performance.now();
    Atomics.store(slot.turn, 0, 0);
    return slot;
  }

  /** The failure of one more that waits, if there are already too many, of everyone or of its owner. */
  #queueFull(waiting: number, mine: number): AppError | undefined {
    const { queueMax, queuePerOwnerMax } = this.#options;
    if (waiting >= queueMax) {
      return new AppError("rate_limited", "Too many shape jobs are waiting", {
        details: { reason: "shape_queue_full", max: queueMax },
      });
    }
    if (mine >= queuePerOwnerMax) {
      return new AppError("rate_limited", "This person has too many shape jobs waiting", {
        details: { reason: "shape_person_queue_full", max: queuePerOwnerMax },
      });
    }
    return undefined;
  }

  /** A free thread, a new one if there is room, or a place in the queue. */
  #take(job: OpenJob, signal: AbortSignal | undefined, ownTurn: boolean): Promise<Slot> {
    const { owner } = job;
    const resumed = job.started;
    // With someone waiting there is no free thread or place (`#dispatch` shares them out at once),
    // so this does not get ahead of anyone.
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
      const fresh = this.#queue.filter((waiter) => !waiter.resumed);
      const mine = fresh.filter((waiter) => waiter.owner === owner).length;
      const refused = this.#queueFull(fresh.length, mine);
      if (refused !== undefined) return Promise.reject(refused);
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
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(expire, this.#options.waitMs);
      };
      const expire = () => {
        if (ownTurn && this.#busyOf(owner) > 0) arm();
        else {
          waiter.refuse(
            new AppError("rate_limited", "A shape job waited too long for a free worker", {
              details: { reason: "shape_queue_timeout", waitMs: this.#options.waitMs },
            }),
          );
        }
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
        restart: () => {
          if (!resumed && ownTurn) arm();
        },
      };
      const onAbort = () => waiter.refuse(cancelled());
      if (!resumed) arm();
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#queue.push(waiter);
      this.#askTurns();
    });
  }

  /**
   * The waiting one whose turn it is: the one of fewest threads of its owner; if they tie, that of
   * the owner who has gone longest without receiving a thread (never, first); and among those of one
   * same owner, the one that arrived first.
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
   * Forgets when an owner who is no longer there (without a thread or a waiting job) received a
   * thread, if they received it before all those who are there. If they come back, they count as one
   * who never received, and that orders them the same as their old number against those who are
   * there: before those who received after them, and behind those who wait without ever having
   * received (they arrived before). The one who received after some of those who are there is not
   * forgotten yet: coming back as «never» would move them ahead. A job that gives back the turn
   * leaves its owner a moment without a thread or a place in the queue, until it asks for what is
   * left: that is why it is not enough to forget everyone who is not there.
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

  /** Shares out the free threads and places that are left among those waiting. */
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
   * Asks for the turn from as many busy threads as there are jobs waiting that deserve one: the one
   * that waits deserves the thread of an owner who has more threads than theirs. First from the
   * owners with more threads and, among them, from the slice that has taken longest. From the others
   * the request is withdrawn. A job does not ask for the turn from another of its same owner: the
   * one that has the thread goes on until it finishes, and the one that waits gets in when it is
   * freed (ADR 0175, «Fourth round»).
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
        // It stays alive until it exits: it counts for the cap and its exit shares out the place.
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
        // What cannot be copied to the thread (a function, for example) is an error of the caller.
        // What was built to transfer and was not transferred is released here.
        for (const buffer of transfer) detach(buffer);
        finish(error);
      }
    });
  }
}
