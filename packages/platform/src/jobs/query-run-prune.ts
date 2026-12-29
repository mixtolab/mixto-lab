/**
 * Cleanup of the run history (`query_run`) and its trace in the audit (ADR 0043, changed by ADR
 * 0116).
 *
 * One `query_run.pruned` row per day and per workspace, not one per hour. Since `audit_log` is
 * insert-only, the day's row cannot be added up as it goes: each batch that deletes history adds
 * what it deleted to its workspace's day in `query_run_prune_day` (in the same transaction as the
 * deletion), and when the day ends `closePruneDays` writes the audit row with the total and deletes
 * the day's one, also in a single transaction.
 *
 * The day is the calendar date in the workspace's time zone, read with the zone reader of
 * `@mixto/core` (ADR 0187: the same one that validates the zone when it is saved, in the workspace
 * settings and at the first startup, and that the relative dates of the query engine use) over the
 * task's time (`now`: that of the database when `tick` calls it). A test checks that it gives the
 * same as `calendarDateIn` of `@mixto/query`.
 *
 * A zone that the reader does not recognize cannot arrive through the app (it is validated on
 * saving), but it can through a direct write to the database. The bad data of one workspace cannot
 * stop the retention of the others: that workspace is left **out of the selection** (its history
 * rows are not deleted and its days are not closed, so nothing is lost), the others carry on, and
 * the skipped workspace is reported in the log (`jobs.housekeeping.workspace_skipped`, with its id
 * and its zone), once per call. No other zone is chosen for it: as soon as the zone is corrected,
 * everything that was left is cleaned and closed.
 */
import { type Logger, zoneClock } from "@mixto/core";
import {
  type Database,
  type DatabaseExecutor,
  queryRun,
  queryRunPruneDay,
  recordAudit,
  workspace,
} from "@mixto/db";
import { and, eq, inArray, lt, notInArray, sql } from "drizzle-orm";

const DAY_MS = 24 * 60 * 60_000;

/**
 * The calendar date (`AAAA-MM-DD`) that it is in a time zone at an instant. A zone that does not
 * exist is an `AppError` with the reason `invalid_timezone`, and an instant outside the years 0001
 * to 9999 in that zone, one with `date_out_of_range`.
 */
export function localDay(timezone: string, instant: Date): string {
  return zoneClock(timezone).dateAt(instant.getTime());
}

/** A workspace that cleanup skipped: the zone reader does not recognize its time zone. */
export interface SkippedWorkspace {
  workspaceId: string;
  timezone: string;
}

/** How many skipped workspaces a log line names: the rest is counted, not listed. */
const SKIPPED_LISTED = 50;

/** The workspaces whose zone the zone reader does not accept, with the zone they have stored. */
async function workspacesWithInvalidZone(
  db: DatabaseExecutor,
  now: Date,
): Promise<SkippedWorkspace[]> {
  const rows = await db
    .select({ workspaceId: workspace.id, timezone: workspace.timezone })
    .from(workspace);
  return rows.filter((row) => {
    try {
      localDay(row.timezone, now);
      return false;
    } catch {
      return true;
    }
  });
}

/** Says in the log which workspaces a cleanup skipped, and why. It never throws. */
function reportSkipped(
  logger: Logger | undefined,
  step: "query_run.prune" | "query_run.close_days",
  skipped: readonly SkippedWorkspace[],
): void {
  if (logger === undefined || skipped.length === 0) return;
  logger.warn("jobs.housekeeping.workspace_skipped", {
    step,
    reason: "invalid_timezone",
    count: skipped.length,
    workspaces: skipped
      .slice(0, SKIPPED_LISTED)
      .map((row) => ({ workspaceId: row.workspaceId, timezone: row.timezone.slice(0, 64) })),
  });
}

/**
 * The database time at this instant (`clock_timestamp()`, not `now()`: the latter is that of the
 * start of the transaction and the sum has to read it **after** taking the lock).
 */
export type DatabaseClock = (tx: DatabaseExecutor) => Promise<Date>;

const databaseClock: DatabaseClock = async (tx) => {
  const result = await tx.execute<{ now: Date | string }>(sql`select clock_timestamp() as now`);
  const value = result.rows[0]?.now;
  return value instanceof Date ? value : new Date(String(value));
};

/**
 * A workspace's turn to add to a day and to close it (ADR 0135): the workspace row, taken with
 * `for no key update`. Both things take it and release it when their transaction ends. It is
 * something the database names (ADR 0067), not a standalone number: two different workspaces do not
 * wait for each other, and whoever inserts history or audit of the workspace (which only takes
 * `for key share` on the row) does not wait either. The only thing that waits is another sum,
 * another close or a change of the settings of the same workspace, which lasts as long as the turn.
 */
export async function lockPruneDays(tx: DatabaseExecutor, workspaceId: string): Promise<void> {
  await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .for("no key update");
}

/** How many history rows are deleted per round: cleanup does not take a huge transaction. */
const QUERY_RUN_PRUNE_BATCH = 5000;
/** How many rounds a cleanup does: what is left is taken by the next hour. */
const QUERY_RUN_PRUNE_ROUNDS = 20;

/**
 * Deletes from the history what went past its retention and adds what was deleted to each workspace's
 * day. Each round deletes at most `QUERY_RUN_PRUNE_BATCH` rows and it does up to
 * `QUERY_RUN_PRUNE_ROUNDS` rounds: what is left is taken by the next hour. Returns how many rows it
 * deleted. The audit row does not come out here: `closePruneDays` writes it when the day ends.
 *
 * A workspace with a zone that the zone reader does not accept is left out of the selection of each
 * batch (see above): if it were only skipped after choosing the rows, its own would fill the batch, the
 * transaction would be undone and the next hour would choose the same ones, forever. Its rows are not
 * deleted. `batchSize` exists for tests.
 */
export async function pruneQueryRuns(
  db: Database,
  now: Date,
  retentionMs: number,
  options: {
    logger?: Logger;
    batchSize?: number;
    /** Abort signal: once triggered, it does not start another batch or delete more (ADR 0135). */
    signal?: AbortSignal;
    /** The database time with which the day of a sum is chosen. It exists for tests. */
    clock?: DatabaseClock;
  } = {},
): Promise<number> {
  const batchSize = options.batchSize ?? QUERY_RUN_PRUNE_BATCH;
  // The workspaces already reported in this call: the warning is not repeated on each batch.
  const reported = new Set<string>();
  let total = 0;
  for (let round = 0; round < QUERY_RUN_PRUNE_ROUNDS; round++) {
    // The task the scheduler gave up as failed stops deleting (ADR 0135).
    if (options.signal?.aborted) break;
    const removed = await pruneQueryRunsBatch(
      db,
      now,
      retentionMs,
      batchSize,
      options.clock ?? databaseClock,
      options.signal,
      (skipped) => {
        const fresh = skipped.filter((row) => !reported.has(row.workspaceId));
        for (const row of fresh) reported.add(row.workspaceId);
        reportSkipped(options.logger, "query_run.prune", fresh);
      },
    );
    total += removed;
    if (removed < batchSize) break;
  }
  return total;
}

async function pruneQueryRunsBatch(
  db: Database,
  now: Date,
  retentionMs: number,
  batchSize: number,
  clock: DatabaseClock,
  signal: AbortSignal | undefined,
  onSkipped: (skipped: SkippedWorkspace[]) => void,
): Promise<number> {
  const before = new Date(now.getTime() - retentionMs);
  const retentionDays = Math.round(retentionMs / DAY_MS);
  return db.transaction(async (tx) => {
    // It may have waited for a connection: if in the meantime it was given up as failed, it does
    // not delete.
    if (signal?.aborted) return 0;
    // It is looked at inside the batch: that way what was skipped is the same as what is used
    // further down to choose.
    const skipped = await workspacesWithInvalidZone(tx, now);
    onSkipped(skipped);
    const old = await tx
      .select({ id: queryRun.id })
      .from(queryRun)
      .where(
        skipped.length === 0
          ? lt(queryRun.createdAt, before)
          : and(
              lt(queryRun.createdAt, before),
              notInArray(
                queryRun.workspaceId,
                skipped.map((row) => row.workspaceId),
              ),
            ),
      )
      .orderBy(queryRun.id)
      .limit(batchSize)
      // Two cleanups at once take different rows: neither waits for the other or gets stuck.
      .for("update", { skipLocked: true });
    if (old.length === 0) return 0;
    const rows = await tx
      .delete(queryRun)
      .where(
        inArray(
          queryRun.id,
          old.map((row) => row.id),
        ),
      )
      .returning({ workspaceId: queryRun.workspaceId });
    const perWorkspace = new Map<string, number>();
    for (const row of rows) {
      perWorkspace.set(row.workspaceId, (perWorkspace.get(row.workspaceId) ?? 0) + 1);
    }
    if (perWorkspace.size === 0) return 0;
    const zones = await tx
      .select({ id: workspace.id, timezone: workspace.timezone })
      .from(workspace)
      .where(inArray(workspace.id, [...perWorkspace.keys()]));
    const zoneOf = new Map(zones.map((row) => [row.id, row.timezone]));
    // In a fixed order: two cleanups that add to the same days take their rows in the same order.
    for (const [workspaceId, runs] of [...perWorkspace].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const timezone = zoneOf.get(workspaceId);
      // A workspace deleted halfway: its history rows go with it (cascade).
      if (timezone === undefined) continue;
      // The lock that the close also takes and, only afterwards, the database time: a close that
      // has already written its day is seen at that time, and one that arrives later waits for this
      // sum.
      await lockPruneDays(tx, workspaceId);
      // The day is never earlier than the database's. `now` is the time the run started with and
      // may be from yesterday (long run, stopped process that wakes up): adding with it to a day
      // that another run had already closed left two audit rows for the same day.
      const at = new Date(Math.max(now.getTime(), (await clock(tx)).getTime()));
      // The database does the sum: two cleanups at once both add, neither overwrites the other.
      await tx
        .insert(queryRunPruneDay)
        .values({
          workspaceId,
          day: localDay(timezone, at),
          runs,
          firstAt: now,
          lastAt: now,
          lastOlderThan: before,
          retentionDays,
        })
        .onConflictDoUpdate({
          target: [queryRunPruneDay.workspaceId, queryRunPruneDay.day],
          set: {
            runs: sql`${queryRunPruneDay.runs} + excluded.runs`,
            firstAt: sql`least(${queryRunPruneDay.firstAt}, excluded.first_at)`,
            // The time, cutoff and retention of the day's most recent cleanup.
            retentionDays: sql`case when excluded.last_at >= ${queryRunPruneDay.lastAt}
              then excluded.retention_days else ${queryRunPruneDay.retentionDays} end`,
            lastOlderThan: sql`case when excluded.last_at >= ${queryRunPruneDay.lastAt}
              then excluded.last_older_than else ${queryRunPruneDay.lastOlderThan} end`,
            lastAt: sql`greatest(${queryRunPruneDay.lastAt}, excluded.last_at)`,
          },
        });
    }
    return rows.length;
  });
}

/**
 * Closes the days that already ended: for each day of a workspace before today (in the workspace's
 * zone) it writes a `query_run.pruned` row with the total, without an author (the task did it), and
 * deletes the day's row. All in one transaction: if something fails or the process dies, no day is
 * lost or written twice. The `delete ... returning` is what takes the day: two instances at once do
 * not both close it (the second waits for the row and no longer finds it).
 *
 * A day on which cleanup deleted nothing has no row here, so it leaves no audit row. If the
 * workspace changes zone, no sum is lost: each day is closed with the rows it has, and at most one
 * same calendar day comes out in two audit rows.
 *
 * A workspace with a zone that the zone reader does not accept is skipped: its days are left
 * unclosed (their sum stays in `query_run_prune_day`) and the others are closed. It is reported in
 * the log, once per call.
 *
 * The close takes, per workspace, the lock of the sums before taking the day. It assumes that `now`
 * does not run ahead of the database time (`tick` takes it from the database): if that failed, a
 * day is closed early and a sum of that same day opens another row that is closed separately; no
 * sum is lost (ADR 0135).
 *
 * Returns how many days it closed.
 */
export async function closePruneDays(
  db: Database,
  now: Date,
  options: { logger?: Logger; signal?: AbortSignal } = {},
): Promise<number> {
  const skipped = new Map<string, SkippedWorkspace>();
  const closed = await closeDays(db, now, skipped, options.signal);
  reportSkipped(options.logger, "query_run.close_days", [...skipped.values()]);
  return closed;
}

async function closeDays(
  db: Database,
  now: Date,
  skipped: Map<string, SkippedWorkspace>,
  signal: AbortSignal | undefined,
): Promise<number> {
  return db.transaction(async (tx) => {
    if (signal?.aborted) return 0;
    const pending = await tx
      .select({
        workspaceId: queryRunPruneDay.workspaceId,
        day: queryRunPruneDay.day,
        timezone: workspace.timezone,
      })
      .from(queryRunPruneDay)
      .innerJoin(workspace, eq(workspace.id, queryRunPruneDay.workspaceId))
      // In a fixed order: two closes at once take the rows in the same order.
      .orderBy(queryRunPruneDay.workspaceId, queryRunPruneDay.day);
    let closed = 0;
    for (const row of pending) {
      let today: string;
      try {
        today = localDay(row.timezone, now);
      } catch {
        skipped.set(row.workspaceId, { workspaceId: row.workspaceId, timezone: row.timezone });
        continue;
      }
      if (row.day >= today) continue;
      // The same lock as the sums: the sum that already started finishes before closing the day,
      // and the one that arrives later chooses its day with the database time, which is no longer
      // this one.
      await lockPruneDays(tx, row.workspaceId);
      const [gone] = await tx
        .delete(queryRunPruneDay)
        .where(
          and(eq(queryRunPruneDay.workspaceId, row.workspaceId), eq(queryRunPruneDay.day, row.day)),
        )
        .returning();
      // Another instance already closed it.
      if (gone === undefined) continue;
      await recordAudit(tx, {
        workspaceId: gone.workspaceId,
        actorId: null,
        action: "query_run.pruned",
        entityType: "query_run",
        after: {
          day: gone.day,
          runs: gone.runs,
          firstAt: gone.firstAt.toISOString(),
          lastAt: gone.lastAt.toISOString(),
          olderThan: gone.lastOlderThan.toISOString(),
          retentionDays: gone.retentionDays,
        },
      });
      closed += 1;
    }
    return closed;
  });
}
