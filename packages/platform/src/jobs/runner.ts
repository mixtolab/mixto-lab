/**
 * Runs the due tasks. The `/api/internal/tick` entry point calls it each time the installation's
 * scheduler asks for it; there is no resident process.
 *
 * Rules:
 * - A due task is taken by a single instance. It is taken with a row lock
 *   (`FOR UPDATE SKIP LOCKED`) and, in the same transaction, its run is noted and its next turn is
 *   moved. Ten instances that receive the call at once leave a single run.
 * - A task does not step on itself: while it has an open run it is not taken again.
 * - It does not catch up: if no one called for an hour, the task runs once and carries on at the
 *   next turn.
 * - A run that fails, that exceeds its maximum time or whose process crashed is left as failed,
 *   with the reason. Never as successful.
 * - An instance only takes the kinds of task it knows: during an update, an old version does not
 *   take (or give up as failed) a new task.
 * - What a run asks of the database carries the deadline of the long work (ADR 0088).
 */
import { createLogger, type Logger, redact, uuidv7 } from "@mixto/core";
import { type Database, job, jobRun, withQueryDeadline } from "@mixto/db";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { nextRunAfter, parseSchedule } from "./schedule";

export interface JobContext {
  db: Database;
  /** The time at which the run was taken. */
  now: Date;
  /** Triggered when the run exceeds its maximum time. */
  signal: AbortSignal;
  logger: Logger;
  job: { id: string; kind: string; workspaceId: string | null; payload: unknown };
}

export interface JobDefinition {
  kind: string;
  /** Maximum time of a run. By default, 5 minutes. */
  maxDurationMs?: number;
  run(context: JobContext): Promise<void>;
}

export interface RunDueJobsOptions {
  /** Time of the call. Without it that of the database is used, the same for all instances. */
  now?: Date;
  /** How many tasks a call takes at most. By default, 20. */
  maxJobs?: number;
  logger?: Logger;
}

export interface TickResult {
  /** Runs taken in this call. */
  started: number;
  succeeded: number;
  failed: number;
  /** Open runs of processes that crashed, closed as failed. */
  abandoned: number;
}

export const DEFAULT_MAX_DURATION_MS = 5 * 60_000;
/** Margin before giving up for crashed an open run that exceeded its maximum time. */
export const ABANDON_GRACE_MS = 60_000;
const MAX_ERROR_LENGTH = 1000;

class JobTimeout extends Error {
  constructor(ms: number) {
    super(`Job run exceeded its maximum duration of ${ms} ms`);
    this.name = "JobTimeout";
  }
}

/** Reason of a failed run, without the values of a query or secrets in addresses. */
export function describeFailure(error: unknown): string {
  const clean = redact(error);
  const text =
    typeof clean === "object" && clean !== null && "message" in clean
      ? `${"name" in clean ? String(clean.name) : "Error"}: ${String(clean.message)}`
      : String(clean);
  return text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH)}…` : text;
}

/** The database time: the same for all instances. */
export async function databaseNow(db: Database): Promise<Date> {
  const result = await db.execute<{ now: Date | string }>(sql`select now() as now`);
  const value = result.rows[0]?.now;
  return value instanceof Date ? value : new Date(String(value));
}

interface Claimed {
  runId: string;
  definition: JobDefinition;
  job: JobContext["job"];
}

export async function runDueJobs(
  db: Database,
  definitions: readonly JobDefinition[],
  options: RunDueJobsOptions = {},
): Promise<TickResult> {
  const logger = options.logger ?? createLogger();
  const at = options.now ?? (await databaseNow(db));
  const byKind = new Map(definitions.map((d) => [d.kind, d]));
  const result: TickResult = { started: 0, succeeded: 0, failed: 0, abandoned: 0 };
  if (byKind.size === 0) return result;

  // 1. Closes the open runs of processes that crashed.
  for (const definition of byKind.values()) {
    const limit = (definition.maxDurationMs ?? DEFAULT_MAX_DURATION_MS) + ABANDON_GRACE_MS;
    const closed = await db
      .update(jobRun)
      .set({
        status: "failed",
        finishedAt: at,
        error: "Abandoned: the run did not finish within its maximum duration",
      })
      .where(
        and(
          eq(jobRun.status, "running"),
          lt(jobRun.startedAt, new Date(at.getTime() - limit)),
          inArray(
            jobRun.jobId,
            db.select({ id: job.id }).from(job).where(eq(job.kind, definition.kind)),
          ),
        ),
      )
      .returning({ id: jobRun.id });
    result.abandoned += closed.length;
    if (closed.length > 0) {
      logger.warn("jobs.run_abandoned", { kind: definition.kind, runs: closed.map((r) => r.id) });
    }
  }

  // 2. Takes the due tasks, notes their run and moves their next turn, all together.
  const claimed = await db.transaction(async (tx) => {
    const due = await tx
      .select()
      .from(job)
      .where(
        and(
          eq(job.enabled, true),
          sql`${job.nextRunAt} <= ${at.toISOString()}::timestamptz`,
          inArray(job.kind, [...byKind.keys()]),
          sql`not exists (select 1 from ${jobRun} where ${jobRun.jobId} = ${job.id} and ${jobRun.status} = 'running')`,
        ),
      )
      .orderBy(job.nextRunAt)
      .limit(options.maxJobs ?? 20)
      .for("update", { of: job, skipLocked: true });

    // The filter above looks at the open runs as they were when the query started. Another call may
    // have noted one and released the row right after; since this one already has the row taken, a
    // second look sees everything committed and no one else can note another.
    const open =
      due.length === 0
        ? []
        : await tx
            .select({ jobId: jobRun.jobId })
            .from(jobRun)
            .where(
              and(
                eq(jobRun.status, "running"),
                inArray(
                  jobRun.jobId,
                  due.map((row) => row.id),
                ),
              ),
            );
    const busy = new Set(open.map((run) => run.jobId));

    const out: Claimed[] = [];
    for (const row of due) {
      const definition = byKind.get(row.kind);
      if (!definition || busy.has(row.id)) continue;
      const schedule = parseSchedule(row.schedule);
      if (!schedule) {
        // A schedule that is not understood is not guessed: the failure is left and the task is
        // turned off.
        await tx.update(job).set({ enabled: false, updatedAt: at }).where(eq(job.id, row.id));
        await tx.insert(jobRun).values({
          jobId: row.id,
          startedAt: at,
          finishedAt: at,
          status: "failed",
          error: `Invalid schedule "${row.schedule}": the job was disabled`,
        });
        result.failed += 1;
        logger.error("jobs.invalid_schedule", { jobId: row.id, kind: row.kind });
        continue;
      }
      const runId = uuidv7();
      await tx
        .update(job)
        .set({ nextRunAt: nextRunAfter(schedule, at), updatedAt: at })
        .where(eq(job.id, row.id));
      await tx
        .insert(jobRun)
        .values({ id: runId, jobId: row.id, startedAt: at, status: "running" });
      out.push({
        runId,
        definition,
        job: { id: row.id, kind: row.kind, workspaceId: row.workspaceId, payload: row.payload },
      });
    }
    return out;
  });
  result.started = claimed.length;

  // 3. Runs what was taken. Each run closes its own, even if it fails or runs over time.
  const startedAt = performance.now();
  const finishedAt = () => new Date(at.getTime() + Math.round(performance.now() - startedAt));
  await Promise.all(
    claimed.map(async ({ runId, definition, job: claimedJob }) => {
      const maxMs = definition.maxDurationMs ?? DEFAULT_MAX_DURATION_MS;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new JobTimeout(maxMs));
        }, maxMs);
      });
      let error: unknown;
      let ok = false;
      try {
        await Promise.race([
          // What the task asks of the database carries the deadline of the long work (ADR 0088): a
          // task deletes or loads a lot at a time, and cannot fall to the deadline meant for a
          // request.
          withQueryDeadline("long", () =>
            definition.run({ db, now: at, signal: controller.signal, logger, job: claimedJob }),
          ),
          timeout,
        ]);
        ok = true;
      } catch (caught) {
        error = caught;
      } finally {
        clearTimeout(timer);
      }
      const closed = await db
        .update(jobRun)
        .set(
          ok
            ? { status: "succeeded", finishedAt: finishedAt() }
            : { status: "failed", finishedAt: finishedAt(), error: describeFailure(error) },
        )
        // If another call already gave it up for crashed, that is respected: it does not turn
        // successful.
        .where(and(eq(jobRun.id, runId), eq(jobRun.status, "running")))
        .returning({ id: jobRun.id });
      if (ok && closed.length > 0) {
        result.succeeded += 1;
      } else {
        result.failed += 1;
        logger.error("jobs.run_failed", {
          jobId: claimedJob.id,
          kind: claimedJob.kind,
          runId,
          error: ok ? "closed as abandoned by another call" : error,
        });
      }
    }),
  );
  return result;
}
