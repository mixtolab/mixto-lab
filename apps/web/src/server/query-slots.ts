/**
 * Concurrency per connection (F1 task 11, ADR 0034): how many queries run at once against one same source,
 * adding up all instances, and a short queue for those that do not fit.
 *
 * The state lives in the database, in rows with expiry (`query_slot`), and is taken and released in short
 * transactions under the lock of the connection row (`for no key update`, and never waiting for it more
 * than a short stretch: ADR 0034, "The allocation lock"). Nothing depends on the memory of a process or
 * on a database connection lasting longer than the transaction: it serves with several instances and with
 * a connection intermediary in transaction mode (ADR 0017). A row expires on its own, so a process that
 * crashed does not leave the connection occupied forever.
 *
 * Since task 24 (ADR 0114) the sharing also takes care of the person: never more than N foreground queries
 * of theirs running across all connections, at most Q waiting on one connection, and on a connection with
 * cap 3 or more a slot is always left for another person. To count what belongs to a person without two
 * steps counting it at once, each step takes first the person row (`query_person_lock`) and then that of
 * the connection, always in that order, in a transaction in `read committed`.
 *
 * Who receives the slot that is freed: among those who can take it (the connection has a slot, their
 * person is not at their cap, and if background the connection has not already given it the half), the one
 * whose person holds the fewest slots on this connection; if they tie, the one that arrived first. Whoever
 * cannot take it (their person is at their cap) does not hold back those waiting behind.
 *
 * Since another change (ADR 0118, second round) the long query the next taking is going to run holds its
 * slot: the signal (`query_job_signal`, see `query-signal.ts`) names, per family, at most one active one
 * in the whole installation. Whoever waits in the direct queue of their connection sees it as one more
 * seat and leaves it the slot that corresponds to it. The other long queries hold nothing. See
 * `signalSeats`.
 */
import { AppError, type Logger } from "@mixto/core";
import {
  connection,
  type Database,
  type DatabaseExecutor,
  queryJob,
  queryPersonLock,
  querySlot,
} from "@mixto/db";
import { cancelledError } from "@mixto/query";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";

export interface SlotPolicy {
  /** How many run at once. */
  maxConcurrent: number;
  /** How many can wait their turn, at most. */
  maxWaiting: number;
  /** How long each one waits, at most. */
  maxWaitMs: number;
  /**
   * How many foreground queries a person can have running, adding up all their connections. Without
   * it, that of the connection: a per-person cap greater than the total is not an error, the lower
   * rules.
   */
  maxPerPerson?: number;
  /**
   * How many a person can have waiting in the queue of one connection. Without it, `maxWaiting`.
   */
  maxWaitingPerPerson?: number;
}

/**
 * On a connection with cap 3 or more, a person occupies at most the cap minus 1: a slot is always
 * left for another. With cap 1 or 2 there is no reserve (ADR 0114: a person may occupy the whole
 * connection, and whoever works alone loses a slot only with cap 3 or more).
 */
export function personShareOnConnection(cap: number): number {
  return cap >= 3 ? cap - 1 : cap;
}

/**
 * How many slots of a connection can be occupied by background jobs (refreshes and prewarming):
 * half rounded down, and one at least. With cap 1 the half is zero and the background would never
 * run: it is left the only slot, but behind whoever arrived before (ADR 0114).
 */
export function backgroundShare(cap: number): number {
  return Math.max(1, Math.floor(cap / 2));
}

/**
 * Without a slot because of its connection: it is full or, for a background one, its half is already
 * taken even if free slots remain. It is a single function on purpose (second round review): the
 * sharing uses it (`planSeats`), which is what whoever writes the signal notes a query as without a
 * slot with, and whoever reads the signal to know which one is active (`looksFull`, `signalSeats`).
 * With two different rules, a refresh without a slot because of the half was noted as without a slot
 * and, on reading it, passed as the active one: it could not take its slot, and the one that could on
 * another connection stopped holding.
 */
export function noRoom(
  background: boolean,
  running: number,
  backgroundRunning: number,
  cap: number,
): boolean {
  return running >= cap || (background && backgroundRunning >= backgroundShare(cap));
}

/** The policy of a connection: that of the installation, lowered by what the connection asks. */
export function slotPolicyFor(install: SlotPolicy, connectionMax: number | null): SlotPolicy {
  return {
    ...install,
    maxConcurrent: Math.min(install.maxConcurrent, connectionMax ?? install.maxConcurrent),
  };
}

/** Why a query does not get in now: the connection has no slot, or its person is at their cap. */
export type SlotBlock = "connection" | "person";

export interface SlotOptions {
  /** Whose the query is. The per-person caps count their slots across all connections. */
  userId: string;
  /** How long the slot stays, at most, even if whoever took it does not release it. */
  holdMs: number;
  /** With `false` it does not wait: if there is no slot, `acquireSlot` returns `null`. */
  wait: boolean;
  /**
   * Background (refreshes of what expired and prewarming): nobody waits for its answer. It does not
   * count for the person's caps, and the connection gives it at most half of its slots.
   */
  background?: boolean | undefined;
  /**
   * Its person launched several at once and is waiting for all of them (a page with its charts): with
   * their part of the queue full, it waits for room in it instead of being turned down, up to the same
   * deadline (ADR 0460). Whoever says it bounds how many it launches.
   */
  patient?: boolean | undefined;
  /**
   * Since when whoever does not wait in the queue (`wait: false`, the long query queue) has been
   * asking: their turn is that of their arrival and not that of each time they ask again. That way
   * a long query that has been longer than any of those waiting is not left behind those that
   * arrived later.
   */
  arrivedAt?: Date | undefined;
  /** It is activated if whoever waits stops waiting. */
  signal?: AbortSignal | undefined;
  /**
   * How whoever waits their turn sleeps between one poll and the next. By default, `pause`. Every wait of the
   * queue goes through here, so whoever tests it receives it from outside: they see whether a response slept
   * and can give it a short wait, without measuring time (ADR 0092, revision). It must return when `signal`
   * is activated.
   */
  sleep?: ((ms: number, signal: AbortSignal | undefined) => Promise<void>) | undefined;
  /**
   * It is called inside the same transaction that takes the slot, with its number: what it does is done
   * or undone together with the slot (another change: taking the slot and noting it on the query are not
   * two writes). It must be short: it runs with the person and connection locks taken.
   */
  onTaken?: ((tx: DatabaseExecutor, slotId: string) => Promise<boolean | undefined>) | undefined;
  /**
   * The attempt of a long query (`wait: false`), with its number and its arrival time. If there is a
   * slot, the slot row carries the number of the query (`query_slot.id = query_job.id`). If not, it
   * returns `null` without writing anything: the long query does not wait inside the call (ADR 0034)
   * or leave a row in the queue (ADR 0118, second round: what holds a slot is the signal). With
   * `turn`, the step takes the lock of the query row before touching any slot row (query → slot, the
   * order in which `finish` closes a query). `onTaken` runs with that lock taken, before writing the
   * slot row, and `false` says the query is no longer pending and the slot is not taken.
   */
  turn?: TurnOptions | undefined;
  /** It is called on releasing the slot this request took (see `slotById`). */
  afterRelease?: ((connectionId: string) => void) | undefined;
  /**
   * Why there was no slot the last time it was looked at (for whoever does not wait and receives
   * `null`).
   */
  explain?: ((block: SlotBlock) => void) | undefined;
  /** Where it is warned that the instances use different caps (`query.slots.policy_mismatch`). */
  logger?: Pick<Logger, "warn"> | undefined;
  /**
   * It is called inside each step, with its locks taken, after reading the state of the connection
   * and the signal and before deciding. It is for tests: they order two steps with a barrier,
   * without time waits (ADR 0118, second round, "What is assumed, and what happens if it
   * fails"). Nobody else uses it.
   */
  afterLook?: (() => Promise<void>) | undefined;
}

/** The attempt of a long query (`SlotOptions.turn`). */
export interface TurnOptions {
  /**
   * The number of the long query: it is also that of its row in `query_slot` if it takes a slot.
   */
  id: string;
  /**
   * When it was asked: its turn is that of its arrival and not that of each time it tries again.
   */
  arrivedAt: Date;
}

export interface Slot {
  readonly id: string;
  /** Releases the slot. Releasing it twice is not an error. */
  release(): Promise<void>;
}

/**
 * A slot taken on a connection, by its number. Jobs use it between one call and another.
 * `afterRelease` runs on releasing it, with the connection: in server mode, it wakes the long query
 * runner (ADR 0118).
 */
export function slotById(
  db: Database,
  id: string,
  afterRelease?: (connectionId: string) => void,
): Slot {
  return {
    id,
    async release() {
      const [gone] = await db
        .delete(querySlot)
        .where(eq(querySlot.id, id))
        .returning({ connectionId: querySlot.connectionId, userId: querySlot.userId });
      if (gone === undefined) return;
      waiters.freed(gone.connectionId, gone.userId);
      try {
        afterRelease?.(gone.connectionId);
      } catch {
        // Waking is a help: it does not undo having released the slot.
      }
    },
  };
}

/**
 * True if the slot is still taken (`running`) and did not expire: a row that waits is not a slot.
 */
export async function slotExists(db: Database, id: string): Promise<boolean> {
  const [row] = await db
    .select({ id: querySlot.id })
    .from(querySlot)
    .where(
      and(
        eq(querySlot.id, id),
        eq(querySlot.state, "running"),
        sql`${querySlot.expiresAt} >= now()`,
      ),
    );
  return row !== undefined;
}

/** Who waits their turn in this process, between one look at the queue and the next. */
class Waiter {
  /** Their row in the queue, or `null` while they wait for room in it. */
  id: string | null = null;
  private bell = new AbortController();
  private freed = false;

  constructor(
    readonly connectionId: string,
    readonly userId: string,
  ) {}

  /** `freed`: a slot was released, and nobody has looked yet at whose it is. */
  call(freed: boolean): void {
    this.freed ||= freed;
    this.bell.abort();
  }

  /** They are going to look: what they were called for until now is answered with that look. */
  look(): boolean {
    const { freed } = this;
    this.freed = false;
    this.bell = new AbortController();
    return freed;
  }

  /** Sleeps until they are called, or `ms`. If they were called while they looked, they do not sleep. */
  async rest(
    ms: number,
    signal: AbortSignal | undefined,
    sleep: NonNullable<SlotOptions["sleep"]>,
  ): Promise<void> {
    const { bell } = this;
    if (bell.signal.aborted || signal?.aborted) return;
    const ring = () => bell.abort();
    signal?.addEventListener("abort", ring, { once: true });
    await sleep(ms, bell.signal).finally(() => signal?.removeEventListener("abort", ring));
  }
}

/**
 * Those who wait in this process, in the order they arrived (ADR 0480). Whoever releases a slot calls one of
 * them, so that it does not stay empty until somebody looks. Who takes it is still said by the sharing: the one
 * that is called looks, and calls those the sharing gives a slot to. Nothing depends on a call arriving: with
 * several instances each one calls its own, and whoever is not called keeps looking every so often.
 */
class Waiters {
  private readonly all = new Set<Waiter>();

  add(waiter: Waiter): void {
    this.all.add(waiter);
  }

  delete(waiter: Waiter): void {
    this.all.delete(waiter);
  }

  /** A slot of that person on that connection was released, or one of them left the queue. */
  freed(connectionId: string, userId: string): void {
    // The slot is of its connection. The person also has one less, and that counts on all of them.
    const called = new Set<string>();
    for (const one of this.all) {
      if (one.connectionId !== connectionId && one.userId !== userId) continue;
      if (called.has(one.connectionId)) continue;
      called.add(one.connectionId);
      one.call(true);
    }
  }

  /** Slots were released, and it is not said whose: one of each connection looks. */
  freedSomewhere(): void {
    const called = new Set<string>();
    for (const one of this.all) {
      if (called.has(one.connectionId)) continue;
      called.add(one.connectionId);
      one.call(true);
    }
  }

  /** Those the sharing gives a slot to. */
  seated(ids: readonly string[]): void {
    if (ids.length === 0) return;
    for (const one of this.all) if (one.id !== null && ids.includes(one.id)) one.call(false);
  }

  /** One of that person left the queue of that connection: there is room in it for another of theirs. */
  room(connectionId: string, userId: string): void {
    for (const one of this.all) {
      if (one.id !== null || one.connectionId !== connectionId || one.userId !== userId) continue;
      one.call(false);
      return;
    }
  }
}

const waiters = new Waiters();

/** For whoever releases slots by deleting their rows together with something else, once that is committed. */
export const callWaiting = (): void => waiters.freedSomewhere();

/** What the sharing saw of the caps of the other instances, to warn of it. */
interface Mismatch {
  own: { maxConcurrent: number; maxPerPerson: number };
  seen: { maxConcurrent: number[]; maxPerPerson: number[] };
}

type Step =
  /** `next`: the others of the queue that have a slot waiting for them. */
  | { kind: "taken"; id: string; next: readonly string[]; mismatch?: Mismatch }
  | {
      kind: "waiting";
      id: string;
      block: SlotBlock;
      next: readonly string[];
      mismatch?: Mismatch;
    }
  | { kind: "full"; block: SlotBlock; reason: "queue_full" | "person_full"; mismatch?: Mismatch }
  | { kind: "missing" }
  /**
   * The connection lock was not released in the stretch: nothing was touched, it is tried again.
   */
  | { kind: "contended" };

/**
 * How long a sharing step waits for the database locks, at most, on each attempt. It is a short
 * stretch on purpose: past it, the step is undone whole and whoever asked for it looks at their
 * signal and what is left of `maxWaitMs` before trying again. That way no foreign lock (a slow
 * transaction that changes the connection) leaves a call hanging, or the signal without effect, or
 * the deadline of a database statement (ADR 0088) cutting the connection in the middle of the wait.
 */
export const LOCK_WAIT_MS = 250;

/**
 * How many times a sharing step waited for a lock longer than its stretch (`lock_timeout`) and was
 * undone to retry (`contended`), and how many the database undid it because of a deadlock
 * (`deadlocked`, 40P01). It is a measure of this instance (point 2): the load test reads it. It
 * never reaches anyone as an error: it is retried within the deadline of the wait.
 */
export const slotCounters = { contended: 0, deadlocked: 0 };

/** The code of a database error, looked for in the `cause` chain drizzle builds. */
function databaseErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && typeof current === "object" && current !== null; depth++) {
    if ("code" in current && typeof current.code === "string") return current.code;
    current = "cause" in current ? current.cause : undefined;
  }
  return undefined;
}

/** True if the error, or any of those it wraps (`cause`), has that database code. */
function hasDatabaseCode(error: unknown, code: string): boolean {
  let current: unknown = error;
  // drizzle puts the driver error in `cause`, and there may be more than one wrapped.
  for (let depth = 0; depth < 6 && typeof current === "object" && current !== null; depth++) {
    if ("code" in current && current.code === code) return true;
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}

/** True if the error is that of a lock not released in time (`lock_timeout`, 55P03). */
export function isLockTimeout(error: unknown): boolean {
  return hasDatabaseCode(error, "55P03");
}

/**
 * True if the database undid the transaction because of a deadlock (40P01, ADR 0118, "The order
 * of the locks"). As with 55P03, nothing was left written and it can be tried again. Postgres gives
 * it to whoever checks for the deadlock, and whoever has been waiting `deadlock_timeout` checks: a
 * path that waits less (`LOCK_WAIT_MS`) comes out before with 55P03, except in an installation with
 * a shorter `deadlock_timeout`.
 */
export function isDeadlock(error: unknown): boolean {
  return hasDatabaseCode(error, "40P01");
}

const interval = (ms: number) =>
  sql`(${Math.max(1, Math.round(ms))}::int * interval '1 millisecond')`;

/**
 * How long the turn of whoever waits lives if they stop looking. Whoever waits renews it on each
 * turn (at most every 250 ms): if their process crashes, their turn goes away in a few seconds and
 * does not leave those coming behind stopped until their whole wait ends (review).
 */
export const WAITING_TTL_MS = 5000;

/**
 * Takes the person row (`for no key update`), creating it the first time. It always goes before
 * that of the connection: that order, the same on all paths, is what avoids the deadlock between
 * two people and two connections. It is a row of its own and not that of `user`, which the profile,
 * the OIDC sign-in and the sessions write. With `lock_timeout` already set, a lock that is not
 * released ends in 55P03 and the step is undone.
 */
export async function lockPerson(tx: DatabaseExecutor, userId: string): Promise<void> {
  const mine = () =>
    tx
      .select({ id: queryPersonLock.userId })
      .from(queryPersonLock)
      .where(eq(queryPersonLock.userId, userId))
      .for("no key update");
  if ((await mine()).length > 0) return;
  try {
    await tx.insert(queryPersonLock).values({ userId }).onConflictDoNothing();
  } catch (error) {
    if (databaseErrorCode(error) === "23503") throw new AppError("not_found", "Person not found");
    throw error;
  }
  // If another created it at the same time, the `insert` waited for them to commit and did nothing:
  // now it is there.
  if ((await mine()).length === 0) throw new AppError("internal", "The person lock was not saved");
}

/**
 * `set_config('lock_timeout', …)` local to the transaction. An integer from 1 up: with 0 there is no
 * deadline.
 */
export function setLockTimeout(tx: DatabaseExecutor, ms: number) {
  return tx.execute(
    sql`select set_config('lock_timeout', ${`${Math.max(1, Math.floor(ms))}ms`}, true)`,
  );
}

/**
 * The sharing transactions run in `read committed` on purpose, and not in what the database brings
 * by default: with `repeatable read` the step would see the slots from before waiting for the lock
 * and the cap would not hold (ADR 0034 assumed it; ADR 0114 asks for it and tests it).
 */
export const SLOT_ISOLATION = { isolationLevel: "read committed" } as const;

/** How long a person lock that is not released is retried, at most, before rejecting. */
export const PERSON_LOCK_BUDGET_MS = 5000;

/**
 * Runs `work` in a transaction with the person lock taken, in `read committed`. It is what whoever
 * counts something of the person and writes according to what was counted uses (the cap of long
 * queries): two requests at once, on two instances, queue up and the second counts what the first
 * left. A lock not released in a stretch is retried up to `budgetMs`; past that, the request is
 * rejected as `rate_limited` (`person_busy`), never as another error.
 */
export async function inPersonLock<T>(
  db: Database,
  userId: string,
  work: (tx: DatabaseExecutor) => Promise<T>,
  budgetMs: number = PERSON_LOCK_BUDGET_MS,
): Promise<T> {
  const started = performance.now();
  for (;;) {
    try {
      return await db.transaction(async (tx: DatabaseExecutor) => {
        await setLockTimeout(tx, LOCK_WAIT_MS);
        await lockPerson(tx, userId);
        return work(tx);
      }, SLOT_ISOLATION);
    } catch (error) {
      // A lock not released in time, or a deadlock: the transaction was undone whole.
      const cause = isLockTimeout(error) ? "lock_timeout" : isDeadlock(error) ? "deadlock" : null;
      if (cause === null) throw error;
      if (cause === "lock_timeout") slotCounters.contended += 1;
      else slotCounters.deadlocked += 1;
      if (performance.now() - started >= budgetMs) {
        throw new AppError("rate_limited", "You have too many requests in progress", {
          details: { reason: "person_busy", cause },
        });
      }
    }
  }
}

/** A seat in the queue of a connection: whoever waits their turn, or the long query that holds a slot. */
export interface PlanSeat {
  id: string;
  userId: string;
  background: boolean;
  /** The arrival time, in milliseconds. */
  createdAt: number;
  /**
   * `direct`: whoever waits in the direct queue. `turn`: a long query, the active one of the signal
   * or the one it tries now. `me`: whoever asks now through the direct queue, whether or not they
   * have written their row.
   */
  kind: "direct" | "turn" | "me";
}

/** What a person has running in the foreground, on any connection. */
export interface HeldSlot {
  userId: string;
  connectionId: string;
  maxPerPerson: number;
}

export interface PlanInput {
  /** The cap of the connection of whoever asks (already lowered by the connection). */
  maxConcurrent: number;
  /** The per-person cap of whoever asks. */
  maxPerPerson: number;
  connectionId: string;
  running: readonly { background: boolean; maxConcurrent: number }[];
  held: readonly HeldSlot[];
  seats: readonly PlanSeat[];
}

export interface Plan {
  /** The cap that holds: the lower of one's own and those of the running slots. */
  cap: number;
  /** How many slots are free. */
  free: number;
  /** Why a seat cannot take a slot now; `null` if it can. */
  blockOf(seat: PlanSeat): SlotBlock | null;
  /** The seats that can take a slot, in the order in which they are shared out. */
  order: readonly PlanSeat[];
  /**
   * The seats that have a slot waiting for them: of `order`, the first ones that fit in the free
   * slots counting those ahead. A seat that could no longer take its own when those ahead take
   * theirs (its person would reach their cap, or the background its half) is not here: it holds
   * nothing.
   */
  seated: readonly PlanSeat[];
  /**
   * Why a seat of `order` that is not in `seated` has no slot: the seats ahead leave its person at
   * their cap (`person`), or there are no slots left for it (`connection`).
   */
  waitOf(seat: PlanSeat): SlotBlock;
}

/**
 * The function with which the freed slot is shared out. The sharing step uses it (which decides
 * whether whoever asks takes the slot) and whoever writes the signal (`writeSignal`, which looks
 * whether a long query has a slot): a single one, so that they never say different things.
 *
 * Among the seats that can take a slot (the connection has a slot; their person is under their cap and
 * under the connection cap minus 1; if background, the connection has not already given it the half),
 * first go those of whoever holds the fewest slots of their person on the connection, counting as
 * already occupied the seats of theirs that go ahead: a person with three waiting does not get ahead
 * of another with one. If they tie, the one that arrived first. The first `free` of that list that can
 * still take a slot when those ahead take theirs are the ones that have a slot waiting for them
 * (`seated`): a long query seat ahead holds at most one slot, and whoever waits in the direct queue
 * takes the next one. Since the second round there is at most one long query per family held in the
 * whole installation (the active one of the signal).
 *
 * The caps are counted also between the seats: each seat that receives a slot adds to its person, and
 * if background, to the half of the connection. Without that, four refreshes of four people held the
 * four slots of a connection with cap 4, where the background runs at most two at once, and nobody got
 * in through the direct queue with the connection empty. A seat that cannot take its slot holds none
 * and does not hold back those behind.
 */
export function planSeats(input: PlanInput): Plan {
  const cap = Math.min(input.maxConcurrent, ...input.running.map((slot) => slot.maxConcurrent));
  const share = personShareOnConnection(cap);
  const bgCap = backgroundShare(cap);
  const bgRunning = input.running.filter((slot) => slot.background).length;
  const heldBy = (userId: string) => input.held.filter((slot) => slot.userId === userId);
  const totalOf = (userId: string) => heldBy(userId).length;
  const hereOf = (userId: string) =>
    heldBy(userId).filter((slot) => slot.connectionId === input.connectionId).length;
  const personCapOf = (userId: string) =>
    Math.min(input.maxPerPerson, ...heldBy(userId).map((slot) => slot.maxPerPerson));

  const blockOf = (seat: PlanSeat): SlotBlock | null => {
    if (noRoom(seat.background, input.running.length, bgRunning, cap)) return "connection";
    // Background does not count for the person's caps.
    if (seat.background) return null;
    if (totalOf(seat.userId) >= personCapOf(seat.userId)) return "person";
    if (hereOf(seat.userId) >= share) return "person";
    return null;
  };
  const byArrival = (a: PlanSeat, b: PlanSeat) =>
    a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const able = input.seats.filter((seat) => blockOf(seat) === null).sort(byArrival);
  // The slot each seat of a person gets counts those ahead of it.
  const ahead = new Map<string, number>();
  const rank = new Map<PlanSeat, number>();
  for (const seat of able) {
    const before = ahead.get(seat.userId) ?? 0;
    rank.set(seat, hereOf(seat.userId) + before);
    ahead.set(seat.userId, before + 1);
  }
  const order = [...able].sort(
    (a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0) || byArrival(a, b),
  );
  const free = Math.max(0, cap - input.running.length);
  // Who has a slot waiting for them: the order is walked and each seat that receives a slot counts
  // for the caps of those coming behind.
  const seated: PlanSeat[] = [];
  const overPerson = new Set<PlanSeat>();
  let bgSeated = 0;
  const seatedOf = new Map<string, number>();
  for (const seat of order) {
    if (seated.length >= free) break;
    if (seat.background) {
      if (bgRunning + bgSeated >= bgCap) continue;
      bgSeated += 1;
    } else {
      const mine = seatedOf.get(seat.userId) ?? 0;
      if (
        totalOf(seat.userId) + mine >= personCapOf(seat.userId) ||
        hereOf(seat.userId) + mine >= share
      ) {
        overPerson.add(seat);
        continue;
      }
      seatedOf.set(seat.userId, mine + 1);
    }
    seated.push(seat);
  }
  const waitOf = (seat: PlanSeat): SlotBlock => (overPerson.has(seat) ? "person" : "connection");
  return { cap, free, blockOf, order, seated, waitOf };
}

interface ConnectionState {
  running: { background: boolean; maxConcurrent: number }[];
  /** All the current rows of the connection, to see whether the caps match between instances. */
  rows: { maxConcurrent: number; maxPerPerson: number }[];
  /** Those waiting in the direct queue: all the current `waiting` rows. */
  waiting: { id: string; userId: string; background: boolean; createdAt: Date }[];
  held: HeldSlot[];
}

/**
 * What the sharing needs to know of some connections, without locks: the running slots, those
 * waiting in the direct queue and what the people involved have in the foreground across all their
 * connections. It reads all the connections at once: whoever writes the signal looks at several.
 */
export async function readStates(
  exec: DatabaseExecutor,
  connectionIds: readonly string[],
  extraUsers: readonly string[],
): Promise<Map<string, ConnectionState>> {
  const states = new Map<string, ConnectionState>();
  if (connectionIds.length === 0) return states;
  for (const id of connectionIds) states.set(id, { running: [], rows: [], waiting: [], held: [] });
  const rows = await exec
    .select({
      id: querySlot.id,
      connectionId: querySlot.connectionId,
      state: querySlot.state,
      userId: querySlot.userId,
      background: querySlot.background,
      maxConcurrent: querySlot.maxConcurrent,
      maxPerPerson: querySlot.maxPerPerson,
      createdAt: querySlot.createdAt,
    })
    .from(querySlot)
    .where(
      and(
        inArray(querySlot.connectionId, [...connectionIds]),
        sql`${querySlot.expiresAt} >= now()`,
      ),
    );
  for (const row of rows) {
    const state = states.get(row.connectionId);
    if (state !== undefined) addRow(state, row);
  }
  const users = [
    ...new Set([
      ...extraUsers,
      ...rows.filter((row) => row.state === "waiting").map((row) => row.userId),
    ]),
  ];
  if (users.length > 0) {
    const held = await exec
      .select({
        userId: querySlot.userId,
        connectionId: querySlot.connectionId,
        maxPerPerson: querySlot.maxPerPerson,
      })
      .from(querySlot)
      .where(
        and(
          inArray(querySlot.userId, users),
          eq(querySlot.state, "running"),
          eq(querySlot.background, false),
          sql`${querySlot.expiresAt} >= now()`,
        ),
      );
    for (const state of states.values()) state.held = held;
  }
  return states;
}

/** A current `query_slot` row, as the sharing counts it. */
interface LiveSlot {
  id: string;
  connectionId: string;
  state: "running" | "waiting";
  userId: string;
  background: boolean;
  maxConcurrent: number;
  maxPerPerson: number;
  createdAt: Date;
}

function addRow(state: ConnectionState, row: LiveSlot): void {
  state.rows.push(row);
  if (row.state === "running") {
    state.running.push({ background: row.background, maxConcurrent: row.maxConcurrent });
  } else {
    state.waiting.push(row);
  }
}

/**
 * What a sharing step looks at, with the person and connection locks already taken, in a single
 * statement: it cleans what expired of the connection, reads the signal (and notes the version read),
 * the current rows of the connection and what the people involved have in the foreground across all
 * their connections. Before, it was four round trips with the person lock taken, and between one and
 * another the transaction was left `idle in transaction` waiting for Node: with the CPU full, the
 * requests of one same person queued behind that time (ADR 0201).
 *
 * Everything comes from the same snapshot. The cleanup is not seen in what is read, but it is not
 * needed: what it deletes is expired and what is read filters `expires_at >= now()`. The people
 * involved are the same as before: whoever asks, those waiting in the direct queue of the connection
 * and those of the signal on it.
 */
export function lookStatement(connectionId: string, userId: string): SQL {
  return sql`
    with cleaned as (
      -- Salta las vencidas que otro tiene tomadas (ADR 0118, "The order of the locks").
      delete from query_slot where id in (
        select id from query_slot
        where connection_id = ${connectionId} and expires_at < now()
        for update skip locked
      )
      returning id
    ),
    sig as (${signalStatement(true)}),
    live as (
      select id, connection_id, state, user_id, background, max_concurrent, max_per_person, created_at
      from query_slot
      where connection_id = ${connectionId} and expires_at >= now()
    ),
    users as (
      select ${userId}::uuid as user_id
      union select user_id from live where state = 'waiting'
      union select user_id from sig where connection_id = ${connectionId} and user_id is not null
    ),
    held as (
      select user_id, connection_id, max_per_person
      from query_slot
      where user_id in (select user_id from users) and state = 'running' and not background
        and expires_at >= now()
    )
    select
      (select coalesce(json_agg(sig order by sig.family, sig.ord), '[]'::json) from sig) as signal,
      (select coalesce(json_agg(live), '[]'::json) from live) as live,
      (select coalesce(json_agg(held), '[]'::json) from held) as held`;
}

async function look(
  exec: DatabaseExecutor,
  connectionId: string,
  userId: string,
): Promise<{ signal: SignalMember[]; state: ConnectionState }> {
  const result = await exec.execute<{
    signal: SignalRow[];
    live: {
      id: string;
      connection_id: string;
      state: "running" | "waiting";
      user_id: string;
      background: boolean;
      max_concurrent: number;
      max_per_person: number;
      created_at: string;
    }[];
    held: { user_id: string; connection_id: string; max_per_person: number }[];
  }>(lookStatement(connectionId, userId));
  const [row] = result.rows;
  if (row === undefined) throw new AppError("internal", "The slot state was not read");
  const state: ConnectionState = { running: [], rows: [], waiting: [], held: [] };
  for (const slot of row.live) {
    addRow(state, {
      id: slot.id,
      connectionId: slot.connection_id,
      state: slot.state,
      userId: slot.user_id,
      background: slot.background,
      maxConcurrent: slot.max_concurrent,
      maxPerPerson: slot.max_per_person,
      createdAt: new Date(slot.created_at),
    });
  }
  state.held = row.held.map((slot) => ({
    userId: slot.user_id,
    connectionId: slot.connection_id,
    maxPerPerson: slot.max_per_person,
  }));
  return { signal: membersOf(row.signal), state };
}

/** The cap that holds on a connection: one's own, lowered by those of the running slots. */
export function capOf(maxConcurrent: number, state: Pick<ConnectionState, "running">): number {
  return Math.min(maxConcurrent, ...state.running.map((slot) => slot.maxConcurrent));
}

const seatOf = (
  row: { id: string; userId: string; background: boolean; createdAt: Date },
  kind: "direct" | "turn",
): PlanSeat => ({
  id: row.id,
  userId: row.userId,
  background: row.background,
  createdAt: row.createdAt.getTime(),
  kind,
});

// ── The signal (ADR 0118, second round) ────────────────────────────────────────────────────

/**
 * How long the signal holds since the last time someone who runs renewed it (the task call or a
 * local runner). A request or a close change the list, never the clock. Without renewal for this
 * time, nothing holds a slot and the direct queue is left as in main.
 */
export const SIGNAL_TTL_MS = 120_000;

/**
 * The name of the local transaction setting where the step notes which version of the signal it
 * read (`whole:<n>,async:<n>`). The load test watcher reads it.
 */
export const SIGNAL_SEEN_SETTING = "mixto.signal_seen";

/** A query of the signal, as the step sees it: just enough to know whether it is the active one. */
export interface SignalMember {
  family: string;
  version: number;
  lastGranted: boolean;
  /** Someone who runs renewed it less than `SIGNAL_TTL_MS` ago. */
  valid: boolean;
  /** The position on the list, from 1; `null` in the row of a family without queries. */
  ord: number | null;
  id: string | null;
  /**
   * Without a requested cancellation, and queued without a current taking, or taken by a call that is
   * still asking for its slot (`running`, without a slot or a launched job and with the taking
   * current). The one that runs, was closed or was asked to cancel no longer is. If the one being
   * tried stopped being so, in that while its connection no longer held the slot for it and whoever
   * waits in the direct queue took it away.
   */
  pending: boolean;
  connectionId: string | null;
  userId: string | null;
  /** Occupies the background half on its connection (a refresh or a prewarming). */
  background: boolean;
  /** It is a refresh of what expired: it goes behind what a person asked for (ADR 0111). */
  refresh: boolean;
  /**
   * A refresh whose connection was seen full while it was still on the list: if it is the active one,
   * it holds.
   */
  granted: boolean;
  createdAt: Date | null;
  /**
   * Slots taken on its connection, and the lowest cap with which they were taken (`null` without
   * any).
   */
  running: number;
  capSeen: number | null;
  /** Of those slots, the background ones: those that count for the background half. */
  backgroundRunning: number;
}

/** A row of the signal statement, as it arrives from the database or inside a `json`. */
type SignalRow = {
  family: string | null;
  version: string | number | null;
  last_granted: boolean | null;
  valid: boolean | null;
  ord: string | number | null;
  id: string | null;
  pending: boolean | null;
  connection_id: string | null;
  user_id: string | null;
  background: boolean | null;
  refresh: boolean | null;
  granted: boolean | null;
  created_at: Date | string | null;
  running: number | null;
  cap_seen: number | null;
  background_running: number | null;
};

function membersOf(rows: readonly SignalRow[]): SignalMember[] {
  return rows.flatMap((row) =>
    row.family === null
      ? []
      : [
          {
            family: row.family,
            version: Number(row.version ?? 0),
            lastGranted: row.last_granted === true,
            valid: row.valid === true,
            ord: row.ord === null ? null : Number(row.ord),
            id: row.id,
            pending: row.pending === true,
            connectionId: row.connection_id,
            userId: row.user_id,
            background: row.background === true,
            refresh: row.refresh === true,
            granted: row.granted === true,
            createdAt: row.created_at === null ? null : new Date(row.created_at),
            running: Number(row.running ?? 0),
            capSeen: row.cap_seen === null ? null : Number(row.cap_seen),
            backgroundRunning: Number(row.background_running ?? 0),
          },
        ],
  );
}

/**
 * Reads the signal of both families, with what is needed of each query and of its connection, in a
 * single statement: everything is from the same snapshot. The step leaves noted in the same statement
 * the versions read in `SIGNAL_SEEN_SETTING`, local to the transaction (`record`); whoever writes the
 * signal reads it without noting anything.
 */
export async function readSignal(
  exec: DatabaseExecutor,
  options: { record?: boolean } = {},
): Promise<SignalMember[]> {
  const result = await exec.execute<SignalRow>(signalStatement(options.record ?? true));
  return membersOf(result.rows);
}

/**
 * The statement of `readSignal`. It goes apart so that a test looks at its estimated cost: it runs
 * on each step of the sharing, and if that cost goes past the threshold of the Postgres compiler
 * (`jit_above_cost`) each step pays the compilation (second round review, ADR 0118).
 */
export function signalStatement(record: boolean): SQL {
  const ttl = interval(SIGNAL_TTL_MS);
  return sql`
    with s as (
      select family, version, last_granted, renewed_at, members, granted from query_job_signal
    ),
    seen as (
      select ${
        record
          ? sql`set_config(${SIGNAL_SEEN_SETTING},
        coalesce((select string_agg(family || ':' || version, ',' order by family) from s), 'none'),
        true)`
          : sql`null`
      } as v
    )
    select x.* from seen left join (
      select s.family, s.version, s.last_granted,
             coalesce(s.renewed_at > now() - ${ttl}, false) as valid,
             m.ord, m.id,
             coalesce(j.cancel_requested_at is null
                      and ((j.status = 'queued'
                            and (j.lease_until is null or j.lease_until < now()))
                           or (j.status = 'running' and j.slot_id is null and j.ticket is null
                               and j.lease_until >= now())), false) as pending,
             j.connection_id, j.user_id,
             coalesce(j.refresh_key is not null or j.origin = 'prewarm', false) as background,
             coalesce(j.refresh_key is not null, false) as refresh,
             coalesce(m.id = any(s.granted), false) as granted,
             j.created_at,
             r.running, r.cap_seen, r.background_running
      from s
      left join lateral unnest(s.members) with ordinality as m(id, ord) on true
      left join query_job j on j.id = m.id
      -- Los lugares tomados de la conexión de cada consulta, en una sola lectura. Con una subconsulta
      -- por cada número, el costo que estima Postgres sin estadísticas de la señal pasaba el umbral
      -- de su compilador (jit_above_cost) y cada paso del reparto pagaba la compilación (revisión de
      -- la segunda ronda, ADR 0118).
      left join lateral (
        select count(*)::int as running,
               min(q.max_concurrent)::int as cap_seen,
               (count(*) filter (where q.background))::int as background_running
        from query_slot q
        where q.connection_id = j.connection_id and q.state = 'running'
          and q.expires_at >= now()
      ) r on true
    ) x on true
    order by x.family, x.ord`;
}

/**
 * The active one of a family: the first of its list that is still pending and whose connection is not
 * full.
 *
 * - One of the list that is no longer pending (it runs, was closed, was asked to cancel) cuts the
 *   list: behind it there is no active one until the signal is written again. That way whoever stops
 *   being pending never passes their slot to another without someone writing it.
 * - One without a slot because of its connection (`isFull`: full, or with the background half taken
 *   if background, `noRoom`) lets the next one pass (the head of the queue does not hold back those
 *   of other connections). If its connection is freed, it becomes the active one.
 * - The last one only counts if whoever wrote it had its connection taken (`lastGranted`).
 * - Without renewal for `SIGNAL_TTL_MS`, there is no active one.
 *
 * The active one does not always hold: see `retains`. `list` is of a single family.
 */
export function signalActive(
  list: readonly SignalMember[],
  isFull: (member: SignalMember) => boolean,
): SignalMember | null {
  const sorted = list
    .filter((member) => member.id !== null)
    .sort((a, b) => (a.ord ?? 0) - (b.ord ?? 0));
  const head = sorted[0];
  if (head === undefined || !head.valid) return null;
  for (const [index, member] of sorted.entries()) {
    if (!member.pending || member.userId === null || member.connectionId === null) return null;
    if (isFull(member)) continue;
    if (index === sorted.length - 1 && !head.lastGranted) return null;
    return member;
  }
  return null;
}

/**
 * Whether the active one holds its slot (ADR 0118, second round, D3). Foreground, always: the
 * following call runs it first (the honored active one). A refresh, only if its connection was seen
 * full while it was still on the list (`granted`): one that has a slot and does not run is because
 * foreground goes first (ADR 0111), and holding the slot for it left it closed for nothing.
 */
export const retains = (member: SignalMember): boolean => !member.refresh || member.granted;

/**
 * A query without a slot because of its connection, seen without its lock: its taken slots against
 * the lowest cap with which they were taken, with the same rule as the sharing (`noRoom`).
 */
export const looksFull = (member: SignalMember): boolean =>
  member.capSeen !== null &&
  noRoom(member.background, member.running, member.backgroundRunning, member.capSeen);

/**
 * The taken slots of the connection of whoever asks, read under its lock, and the cap that holds.
 */
export interface OwnRoom {
  running: number;
  backgroundRunning: number;
  cap: number;
}

/**
 * The long queries that hold a slot on a connection: the active one of each family, if it is of this
 * connection and holds (`signalActive`, `retains`).
 *
 * One's own connection is looked at with its real state (`own`, read under its lock); the others,
 * counting their taken slots against the lowest cap with which they were taken. In both, "without a
 * slot" is the same as for the sharing (`noRoom`). Reading another connection without its lock can only
 * take holding away from this one, never add a wait that does not come from its queue.
 */
export function signalSeats(
  members: readonly SignalMember[],
  connectionId: string,
  own: OwnRoom,
): PlanSeat[] {
  const seats: PlanSeat[] = [];
  const families = new Map<string, SignalMember[]>();
  for (const member of members) {
    if (member.id === null) continue;
    families.set(member.family, [...(families.get(member.family) ?? []), member]);
  }
  for (const list of families.values()) {
    const active = signalActive(list, (member) =>
      member.connectionId === connectionId
        ? noRoom(member.background, own.running, own.backgroundRunning, own.cap)
        : looksFull(member),
    );
    if (
      active === null ||
      active.connectionId !== connectionId ||
      !retains(active) ||
      active.id === null ||
      active.userId === null ||
      active.createdAt === null
    ) {
      continue;
    }
    seats.push({
      id: active.id,
      userId: active.userId,
      background: active.background,
      createdAt: active.createdAt.getTime(),
      kind: "turn",
    });
  }
  return seats;
}

const MISMATCH_LOG_EVERY_MS = 60_000;
const mismatchLoggedAt = new Map<string, number>();

/** Warns, at most once per minute per connection and per process, that the caps do not match. */
function reportMismatch(
  options: SlotOptions,
  connectionId: string,
  mismatch: Mismatch | undefined,
): void {
  if (mismatch === undefined || options.logger === undefined) return;
  const now = Date.now();
  const last = mismatchLoggedAt.get(connectionId);
  if (last !== undefined && now - last < MISMATCH_LOG_EVERY_MS) return;
  if (mismatchLoggedAt.size > 1000) mismatchLoggedAt.clear();
  mismatchLoggedAt.set(connectionId, now);
  options.logger.warn("query.slots.policy_mismatch", {
    connectionId,
    own: mismatch.own,
    seen: mismatch.seen,
  });
}

/**
 * A step of the sharing, under the lock of the person and of the connection: it cleans what expired
 * and, according to whether there is a slot, takes the slot, gets in the queue or says it is full.
 * `waitingId` is the row of whoever is already waiting, if they already got in the queue.
 * `lockWaitMs` is what any lock of the step may wait; if it is not released, the step is undone and
 * returns `contended`.
 */
async function step(
  db: Database,
  connectionId: string,
  policy: SlotPolicy,
  options: SlotOptions,
  waitingId: string | null,
  lockWaitMs: number,
): Promise<Step> {
  try {
    return await attempt(db, connectionId, policy, options, waitingId, lockWaitMs);
  } catch (error) {
    if (isLockTimeout(error)) {
      slotCounters.contended += 1;
      return { kind: "contended" };
    }
    // A deadlock undid the whole step, like a lock that was not released: it is tried again.
    if (isDeadlock(error)) {
      slotCounters.deadlocked += 1;
      return { kind: "contended" };
    }
    throw error;
  }
}

async function attempt(
  db: Database,
  connectionId: string,
  policy: SlotPolicy,
  options: SlotOptions,
  waitingId: string | null,
  lockWaitMs: number,
): Promise<Step> {
  const ownPerPerson = policy.maxPerPerson ?? policy.maxConcurrent;
  const ownQueuePerPerson = policy.maxWaitingPerPerson ?? policy.maxWaiting;
  const background = options.background === true;
  const { turn } = options;
  return db.transaction(async (tx: DatabaseExecutor) => {
    // First statement: it holds for everything that follows in the transaction.
    await setLockTimeout(tx, lockWaitMs);
    // First the person and then the connection, always.
    await lockPerson(tx, options.userId);
    // `for no key update` and not `for update`: both queue whoever shares out, but this one does
    // not collide with the `for key share` any insert takes on a table that points to the
    // connection (`dataset`, `materialization`, `file_upload`, `query_slot`...).
    const [row] = await tx
      .select({ id: connection.id })
      .from(connection)
      .where(eq(connection.id, connectionId))
      .for("no key update");
    if (!row) return { kind: "missing" };
    if (turn !== undefined) {
      // The query before any slot row: person → connection → query → slot. The cleanup below deletes
      // expired slot rows. Without this lock, the step deleted them and then waited for its query in
      // `onTaken`, the reverse of whoever closes queries (`finish`, `failAbandoned`): the two waited
      // for each other and only `lock_timeout` separated them. With the query taken first, the step no
      // longer waits for any query while it has a slot row. It only takes the lock: what happens with
      // a query that was already closed does not change (`onTaken` decides it).
      await tx
        .select({ id: queryJob.id })
        .from(queryJob)
        .where(eq(queryJob.id, turn.id))
        .for("no key update");
    }
    // Cleans, reads the signal and the state in a single round trip (ADR 0201). The cleanup skips the
    // expired rows another has taken (ADR 0118, "The order of the locks"): the step never waits for a
    // slot row. Whoever gives long queries as lost (`failAbandoned`) also writes them, several, in their
    // order and without the connection; waiting for them here, with the connection taken and in the
    // order of the walk, could cross with it. An expired one counts for nothing (what is read looks only
    // at the current ones): the next step deletes it. The signal is read without a lock (ADR 0118,
    // second round): others write it, and this step only needs to know whether a long query holds a slot
    // here. With the signal what the person of its active one has running is also counted.
    const { signal, state } = await look(tx, connectionId, options.userId);
    const turns = signalSeats(signal, connectionId, {
      running: state.running.length,
      backgroundRunning: state.running.filter((slot) => slot.background).length,
      cap: capOf(policy.maxConcurrent, state),
    });
    await options.afterLook?.();

    // Whoever was already waiting: their row of the direct queue. If it is not there (it was given
    // as expired after a long pause of their process), it goes on below as if they arrived again:
    // it goes back to the queue, it does not fail.
    const mineId = turn === undefined ? waitingId : null;
    const mine = mineId === null ? undefined : state.waiting.find((slot) => slot.id === mineId);
    const me: PlanSeat = {
      id: mine?.id ?? turn?.id ?? "",
      userId: options.userId,
      background,
      // Whoever arrives and is not in the queue goes behind everyone, unless they bring their
      // arrival time.
      createdAt:
        mine?.createdAt.getTime() ??
        turn?.arrivedAt.getTime() ??
        options.arrivedAt?.getTime() ??
        Number.POSITIVE_INFINITY,
      kind: turn === undefined ? "me" : "turn",
    };
    const plan = planSeats({
      maxConcurrent: policy.maxConcurrent,
      maxPerPerson: ownPerPerson,
      connectionId,
      running: state.running,
      held: state.held,
      seats: [
        ...state.waiting.filter((slot) => slot.id !== me.id).map((slot) => seatOf(slot, "direct")),
        ...turns.filter((seat) => seat.id !== me.id),
        me,
      ],
    });
    const myBlock = plan.blockOf(me);
    const next = plan.seated.flatMap((seat) => (seat.kind === "direct" ? [seat.id] : []));

    const mismatch: Mismatch | undefined = (() => {
      const seen = state.rows.filter(
        (slot) => slot.maxConcurrent !== policy.maxConcurrent || slot.maxPerPerson !== ownPerPerson,
      );
      if (seen.length === 0) return undefined;
      return {
        own: { maxConcurrent: policy.maxConcurrent, maxPerPerson: ownPerPerson },
        seen: {
          maxConcurrent: [...new Set(seen.map((slot) => slot.maxConcurrent))],
          maxPerPerson: [...new Set(seen.map((slot) => slot.maxPerPerson))],
        },
      };
    })();
    const withMismatch = <T extends Step>(result: T): T =>
      mismatch === undefined ? result : { ...result, mismatch };

    // The slot is taken by whoever is among the first `free` of those who can take it: the long
    // query seats that go ahead each hold at most one slot, and the next one takes it.
    if (plan.seated.includes(me)) {
      const hold = interval(options.holdMs);
      const values = {
        connectionId,
        userId: options.userId,
        background,
        maxConcurrent: policy.maxConcurrent,
        maxPerPerson: ownPerPerson,
        state: "running" as const,
        expiresAt: sql`now() + ${hold}`,
      };
      if (turn !== undefined) {
        // Query → slot, the order in which `finish` closes a query. If the query is no longer
        // pending, the slot is not taken.
        if ((await options.onTaken?.(tx, turn.id)) === false) {
          return withMismatch({ kind: "full", block: "connection", reason: "queue_full" });
        }
        // The slot carries the number of the query. `on conflict do update` in case a row with that
        // number was left (a slot of theirs that expired and nobody cleaned): the slot is always really
        // taken.
        await tx
          .insert(querySlot)
          .values({ ...values, id: turn.id, createdAt: turn.arrivedAt })
          .onConflictDoUpdate({ target: querySlot.id, set: values });
        return withMismatch({ kind: "taken", id: turn.id, next });
      }
      let id: string;
      if (mine) {
        await tx.update(querySlot).set(values).where(eq(querySlot.id, mine.id));
        id = mine.id;
      } else {
        const [taken] = await tx.insert(querySlot).values(values).returning({ id: querySlot.id });
        if (!taken) throw new AppError("internal", "The slot was not saved");
        id = taken.id;
      }
      if (options.onTaken) await options.onTaken(tx, id);
      return withMismatch({ kind: "taken", id, next });
    }
    const block: SlotBlock = myBlock ?? plan.waitOf(me);
    if (turn !== undefined) {
      // The long query does not wait inside the call or leave anything written: what puts it ahead of
      // the direct queue, if it is its turn, is the signal (ADR 0118, second round).
      return withMismatch({ kind: "waiting", id: turn.id, block, next });
    }
    if (mine) {
      await tx
        .update(querySlot)
        .set({ expiresAt: sql`now() + ${interval(WAITING_TTL_MS)}` })
        .where(eq(querySlot.id, mine.id));
      return withMismatch({ kind: "waiting", id: mine.id, block, next });
    }
    if (!options.wait) return withMismatch({ kind: "full", block, reason: "queue_full" });
    // The direct queue has its slots: long queries do not spend them.
    if (state.waiting.length >= policy.maxWaiting) {
      return withMismatch({ kind: "full", block: "connection", reason: "queue_full" });
    }
    // A person does not keep the queue of a connection to themselves: background does not count
    // here.
    if (
      !background &&
      state.waiting.filter((slot) => slot.userId === options.userId && !slot.background).length >=
        ownQueuePerPerson
    ) {
      return withMismatch({ kind: "full", block: "person", reason: "person_full" });
    }
    const [queued] = await tx
      .insert(querySlot)
      .values({
        connectionId,
        userId: options.userId,
        background,
        maxConcurrent: policy.maxConcurrent,
        maxPerPerson: ownPerPerson,
        state: "waiting",
        expiresAt: sql`now() + ${interval(WAITING_TTL_MS)}`,
      })
      .returning({ id: querySlot.id });
    if (!queued) throw new AppError("internal", "The slot was not saved");
    return withMismatch({ kind: "waiting", id: queued.id, block, next });
  }, SLOT_ISOLATION);
}

/**
 * What is told to whoever did not fit: the connection, or they themselves with their own queries.
 */
function busy(
  reason: "queue_full" | "queue_timeout" | "person_full",
  block: SlotBlock,
  policy: SlotPolicy,
): AppError {
  if (block === "person") {
    return new AppError("rate_limited", "You have too many queries running or waiting", {
      details: {
        reason: "person_busy",
        cause: reason,
        maxPerPerson: policy.maxPerPerson ?? policy.maxConcurrent,
        maxWaitingPerPerson: policy.maxWaitingPerPerson ?? policy.maxWaiting,
      },
    });
  }
  return new AppError("rate_limited", "The connection is running too many queries", {
    details: {
      reason: "connection_busy",
      cause: reason,
      maxConcurrent: policy.maxConcurrent,
      maxWaiting: policy.maxWaiting,
    },
  });
}

/** The default wait of the queue: it lasts `ms`, or less if `signal` is activated. */
export function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * Takes a slot on the connection. If there is none, it waits its turn up to `maxWaitMs`, with at
 * most `maxWaiting` waiting; past that, or with the queue full, it throws `rate_limited`. With
 * `wait: false` it does not wait: it returns `null`. If `signal` is activated while it waits, it
 * leaves with `cancelled` and gives up its turn.
 *
 * The only things that come out of here as errors are `rate_limited` (with the reason
 * `connection_busy` or `person_busy`), `cancelled` and `not_found`. A lock not released in time is
 * retried within the deadline of the wait and never reaches whoever asks.
 */
export async function acquireSlot(
  db: Database,
  connectionId: string,
  policy: SlotPolicy,
  options: SlotOptions,
): Promise<Slot | null> {
  const { signal } = options;
  const sleep = options.sleep ?? pause;
  // Whoever left before taking a slot cancelled: it leaves with `cancelled`, not with the raw
  // error.
  if (signal?.aborted) throw cancelledError();
  const started = performance.now();
  /** What is left of the queue wait. */
  const remainingMs = () => policy.maxWaitMs - (performance.now() - started);
  const waiter = new Waiter(connectionId, options.userId);
  /**
   * Why it did not get in the last time it was looked at: it says how it is rejected if the
   * deadline runs out.
   */
  let lastBlock: SlotBlock = "connection";
  let delay = 25;
  /** It was called because a slot was released, and it did not get to look at whose it is. */
  let freed = false;
  const rest = async () => {
    waiters.add(waiter);
    await waiter.rest(delay, signal, sleep);
    delay = Math.min(delay * 2, 250);
  };
  const leave = async () => {
    waiters.delete(waiter);
    if (waiter.id !== null) {
      await db
        .delete(querySlot)
        .where(eq(querySlot.id, waiter.id))
        .catch(() => {});
    }
    // Its place, or the slot it was called for, goes to another.
    if (waiter.id !== null || waiter.look() || freed) waiters.freed(connectionId, options.userId);
  };
  try {
    for (;;) {
      // Whoever does not wait is not left waiting for a lock longer than a stretch; whoever waits,
      // up to what is left of `maxWaitMs`, in stretches so as to look at their signal between one
      // and another.
      const lockWaitMs = Math.min(LOCK_WAIT_MS, options.wait ? remainingMs() : LOCK_WAIT_MS);
      freed = waiter.look() || freed;
      const result = await step(db, connectionId, policy, options, waiter.id, lockWaitMs);
      if (result.kind === "missing") throw new AppError("not_found", "Connection not found");
      if (result.kind === "contended") {
        // No slot to give now: the same as "does not fit" for whoever does not wait.
        if (!options.wait) return null;
        if (signal?.aborted) throw cancelledError();
        if (remainingMs() <= 0) throw busy("queue_timeout", lastBlock, policy);
        continue;
      }
      reportMismatch(options, connectionId, result.mismatch);
      if (result.kind === "taken") {
        waiters.delete(waiter);
        waiters.seated(result.next);
        if (waiter.id !== null) waiters.room(connectionId, options.userId);
        return slotById(db, result.id, options.afterRelease);
      }
      if (result.kind === "full") {
        waiter.id = null;
        options.explain?.(result.block);
        if (!options.wait) return null;
        if (options.patient !== true || result.reason !== "person_full") {
          throw busy(result.reason, result.block, policy);
        }
        lastBlock = result.block;
        if (remainingMs() <= 0) throw busy("queue_timeout", lastBlock, policy);
        await rest();
        if (signal?.aborted) throw cancelledError();
        continue;
      }
      lastBlock = result.block;
      if (options.turn !== undefined || !options.wait) {
        // The long query leaves without a slot: it does not wait inside the call.
        options.explain?.(result.block);
        return null;
      }
      waiter.id = result.id;
      // Only whoever was called for a slot that was released says whose it is: two that are not given one do not
      // call each other.
      if (freed) waiters.seated(result.next);
      freed = false;
      if (performance.now() - started >= policy.maxWaitMs) {
        throw busy("queue_timeout", lastBlock, policy);
      }
      await rest();
      if (signal?.aborted) throw cancelledError();
    }
  } catch (error) {
    await leave();
    throw error;
  }
}
