/**
 * Count of attempts per key, with temporary blocking. There are two kinds of key in the same table,
 * and each one stores `last_attempt_at` with its own meaning. Only this file reads that column:
 *
 * - **Series of failures** (`countAttempt`, `releaseAttempt`, `clearAttempts`, `throttleState`):
 *   sign-in with password and recovery. `last_attempt_at` is the time of the last attempt; the
 *   series goes on as long as each attempt arrives within `windowMs` of the previous one. The
 *   caller counts the attempt before checking the password. If it turned out good, it clears the
 *   count (`clearAttempts`) or discounts only that attempt (`releaseAttempt`). That way, several
 *   attempts launched at once do not go over the maximum: each one waits its turn on the row of its
 *   key.
 * - **Fixed window** (`countInWindow`, `releaseInWindow`): "at most N per window", no matter how
 *   spread out they are. `last_attempt_at` is the START of the window (the first request that
 *   opened it) and does not move while it lasts. The key is stored with the prefix `w:`, which no
 *   series key carries: the two kinds cannot be mixed by mistake.
 *
 * Each kind is measured with a single clock, also when cleaning. The series, with the time of the
 * process that counts (that is how it comes from the sign-in with password). The window, with the
 * database time: neither counting, nor saying how much is left, nor deleting the old ones looks at
 * the process clock, so a process with its time off cannot shorten or delete anyone's window
 * (`pruneWindows`).
 */
import { and, eq, isNull, lt, not, or, sql } from "drizzle-orm";
import type { Database, DatabaseExecutor } from "./client";
import { authThrottle } from "./schema";

export interface ThrottlePolicy {
  /** Failures in a row that are allowed. On reaching this number, the next one is blocked. */
  maxFailures: number;
  /** Two failures more than this time apart do not count as in a row. */
  windowMs: number;
  /** How long the block lasts. */
  lockMs: number;
}

export type ThrottleState = { blocked: false } | { blocked: true; until: Date };

const OPEN: ThrottleState = { blocked: false };

/** Says whether the key is blocked now, without counting anything. */
export async function throttleState(
  db: DatabaseExecutor,
  key: string,
  now: Date = new Date(),
): Promise<ThrottleState> {
  const [row] = await db
    .select({ blockedUntil: authThrottle.blockedUntil })
    .from(authThrottle)
    .where(eq(authThrottle.key, key));
  const until = row?.blockedUntil;
  return until && until > now ? { blocked: true, until } : OPEN;
}

/**
 * Counts an attempt as a failure. If the key was already blocked, it counts nothing and says so. If
 * with this attempt the maximum is reached, it leaves the key blocked for those that follow.
 */
export async function countAttempt(
  db: Database,
  key: string,
  policy: ThrottlePolicy,
  now: Date = new Date(),
): Promise<ThrottleState> {
  return db.transaction(async (tx) => {
    // A single statement creates the row or takes the one that already exists, with its lock. In
    // two steps (create and then take) there would be a gap: another attempt with the same key,
    // which turned out good, could delete the row in between.
    const [row] = await tx
      .insert(authThrottle)
      .values({ key, failures: 0, lastAttemptAt: now })
      .onConflictDoUpdate({ target: authThrottle.key, set: { key: sql`excluded.key` } })
      .returning();
    if (!row) throw new Error("auth_throttle upsert returned no row");

    if (row.blockedUntil && row.blockedUntil > now) {
      return { blocked: true, until: row.blockedUntil };
    }
    // Starts a new series if the block already expired or if the last failure is far back.
    const stale =
      row.blockedUntil !== null || now.getTime() - row.lastAttemptAt.getTime() > policy.windowMs;
    const failures = (stale ? 0 : row.failures) + 1;
    await tx
      .update(authThrottle)
      .set({
        failures,
        lastAttemptAt: now,
        blockedUntil:
          failures >= policy.maxFailures ? new Date(now.getTime() + policy.lockMs) : null,
      })
      .where(eq(authThrottle.key, key));
    return OPEN;
  });
}

/**
 * Discounts an attempt that `countAttempt` already counted and that in the end was not a failure.
 * If the maximum had been reached with that attempt, it lifts the block: the real failures were not
 * enough. It serves for the keys that several people share (a source address), where a good attempt
 * cannot erase the failures of the others.
 */
export async function releaseAttempt(
  db: DatabaseExecutor,
  key: string,
  policy: ThrottlePolicy,
): Promise<void> {
  await db
    .update(authThrottle)
    .set({
      failures: sql`greatest(${authThrottle.failures} - 1, 0)`,
      blockedUntil: sql`case when ${authThrottle.failures} - 1 < ${policy.maxFailures} then null else ${authThrottle.blockedUntil} end`,
    })
    .where(eq(authThrottle.key, key));
}

/** Forgets the failures of a key. It is called when the attempt turned out good. */
export async function clearAttempts(db: DatabaseExecutor, key: string): Promise<void> {
  await db.delete(authThrottle).where(eq(authThrottle.key, key));
}

/**
 * Deletes the rows that are no longer useful and returns how many it deleted. `before` cannot be
 * newer than the longest window of those who count, of either of the two kinds.
 *
 * - **Series of failures:** without a current block and without attempts since `before`, with the
 *   caller's time. A row older than its window no longer adds to any series, so deleting it changes
 *   nothing.
 * - **Fixed windows:** those that started longer ago than the distance between `before` and `now`,
 *   measured with the database time and not with the caller's (`pruneWindows`). The distance does
 *   not depend on what time the process shows; the instant does, and that is why it is not used.
 */
export async function pruneThrottle(
  db: DatabaseExecutor,
  before: Date,
  now: Date = new Date(),
): Promise<number> {
  const removed = await db
    .delete(authThrottle)
    .where(
      and(
        not(isWindowRow),
        lt(authThrottle.lastAttemptAt, before),
        or(isNull(authThrottle.blockedUntil), lt(authThrottle.blockedUntil, now)),
      ),
    )
    .returning({ key: authThrottle.key });
  const windows = await pruneWindows(db, Math.max(0, now.getTime() - before.getTime()));
  return removed.length + windows;
}

// ── Fixed window ───────────────────────────────────────────────────────────────────────

export interface WindowPolicy {
  /** Requests that fit in a window. The next one is rejected until the window closes. */
  max: number;
  /** Duration of the window, from the first request that opened it. */
  windowMs: number;
}

export type WindowCount =
  /**
   * It fitted: `windowStartedAt` identifies the window in which it was counted (to discount it).
   */
  | { blocked: false; windowStartedAt: Date }
  /**
   * It did not fit: nothing was counted, and the quota comes back when the window closes (`until`).
   * `retryAfterMs` is how much is left, subtracted in the database with the same time it was
   * counted with: whoever tells how long to wait does not have to compare `until` with their own
   * clock.
   */
  | { blocked: true; until: Date; retryAfterMs: number };

/** The prefix of window keys as they are stored. No series key carries it. */
const WINDOW_KEY_PREFIX = "w:";

/** The key as it is stored: it never collides with one of a series of failures. */
const windowRowKey = (key: string): string => `${WINDOW_KEY_PREFIX}${key}`;

/** The row is of a fixed window, not of a series of failures. */
const isWindowRow = sql`left(${authThrottle.key}, ${WINDOW_KEY_PREFIX.length}) = ${WINDOW_KEY_PREFIX}`;

/**
 * The database time, to the millisecond (the same value that travels to JavaScript without losing
 * anything).
 */
const databaseNow = sql`date_trunc('milliseconds', now())`;

const nowOf = (now: Date | undefined) =>
  now === undefined ? databaseNow : sql`${now.toISOString()}::timestamptz`;

const millisecondsOf = (ms: number) => sql`(${ms}::double precision * interval '1 millisecond')`;

/**
 * Counts a request in the window of its key. A single statement creates the row or takes the one
 * that exists with its lock, so requests at once, from any instance, do not go over the maximum.
 *
 * - If the window expired (or it is the first one), it starts another with this request.
 * - If it fits, it adds one.
 * - If it does not fit, it leaves marked that it went over (`failures` stays at `max + 1`) and
 *   counts nothing else: rejecting does not lengthen the block, which ends only when the window
 *   closes.
 *
 * Without `now`, the time is that of the database: all instances measure with the same clock.
 */
export async function countInWindow(
  db: DatabaseExecutor,
  key: string,
  policy: WindowPolicy,
  now?: Date,
): Promise<WindowCount> {
  const at = nowOf(now);
  const expired = sql`${at} - ${authThrottle.lastAttemptAt} >= ${millisecondsOf(policy.windowMs)}`;
  const [row] = await db
    .insert(authThrottle)
    .values({ key: windowRowKey(key), failures: 1, lastAttemptAt: at })
    .onConflictDoUpdate({
      target: authThrottle.key,
      set: {
        failures: sql`case when ${expired} then 1 when ${authThrottle.failures} > ${policy.max} then ${authThrottle.failures} else ${authThrottle.failures} + 1 end`,
        lastAttemptAt: sql`case when ${expired} then ${at} else ${authThrottle.lastAttemptAt} end`,
      },
    })
    .returning({
      failures: authThrottle.failures,
      startedAt: authThrottle.lastAttemptAt,
      // What is left until the window closes, with the time it has just been counted with.
      remainingMs:
        sql<number>`extract(epoch from (${authThrottle.lastAttemptAt} + ${millisecondsOf(policy.windowMs)} - ${at})) * 1000`.mapWith(
          Number,
        ),
    });
  if (!row) throw new Error("auth_throttle window upsert returned no row");
  if (row.failures > policy.max) {
    return {
      blocked: true,
      until: new Date(row.startedAt.getTime() + policy.windowMs),
      retryAfterMs: Math.max(0, Math.round(row.remainingMs)),
    };
  }
  return { blocked: false, windowStartedAt: row.startedAt };
}

/**
 * Discounts a request that `countInWindow` already counted and that in the end should not use up
 * quota (it did not get to be made, or it turned out well where only failures are counted). It only
 * discounts if the row is still in the same window: if it closed in between, that request no longer
 * counts in the new one.
 */
export async function releaseInWindow(
  db: DatabaseExecutor,
  key: string,
  policy: WindowPolicy,
  windowStartedAt: Date,
): Promise<void> {
  await db
    .update(authThrottle)
    .set({
      // Past the maximum, `max + 1` only marks that there were rejections: when a counted request
      // leaves, `max - 1` remain counted and that mark no longer applies.
      failures: sql`case when ${authThrottle.failures} > ${policy.max} then ${policy.max - 1} else greatest(${authThrottle.failures} - 1, 0) end`,
    })
    .where(
      and(eq(authThrottle.key, windowRowKey(key)), eq(authThrottle.lastAttemptAt, windowStartedAt)),
    );
}

/**
 * Deletes the windows that started more than `olderThanMs` ago and returns how many it deleted.
 * `olderThanMs` cannot be less than the longest window: a window older than that has already closed
 * and counts for no one.
 *
 * Without `now`, the time is that of the database, the same one with which `countInWindow` opens
 * and closes the windows: the clock of whoever cleans does not come into the count. `now` is
 * injected only in tests, together with that of `countInWindow`.
 */
export async function pruneWindows(
  db: DatabaseExecutor,
  olderThanMs: number,
  now?: Date,
): Promise<number> {
  const removed = await db
    .delete(authThrottle)
    .where(
      and(
        isWindowRow,
        sql`${authThrottle.lastAttemptAt} < ${nowOf(now)} - ${millisecondsOf(olderThanMs)}`,
      ),
    )
    .returning({ key: authThrottle.key });
  return removed.length;
}
