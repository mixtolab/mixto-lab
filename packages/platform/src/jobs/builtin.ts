/**
 * Installation tasks that exist since F0:
 * - `heartbeat`, every minute: it proves that the scheduler calls and that the database responds.
 *   Its trace is its runs in `job_run`.
 * - `housekeeping` (cleanup), every hour: it deletes what is no longer useful so that the tables do
 *   not grow endlessly.
 *
 * Each call also leaves the check of the master key ready (`ensureKeyCheck`) and, if the key is the
 * right one, seals again a batch of secrets stored with a previous key (`resealConnectionSecrets`).
 */
import {
  type Logger,
  SESSION_MAX_AGE_HOURS_LIMIT,
  SESSION_PENDING_EXPIRES_AT_MS,
  type SecretBox,
  uuidv7,
} from "@mixto/core";
import {
  agentGrant,
  type Database,
  invitation,
  job,
  jobRun,
  passwordReset,
  pruneAgentActivity,
  prunePageOpens,
  pruneThrottle,
  session,
} from "@mixto/db";
import { and, eq, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { Cache } from "../cache/types";
import type { FileStore } from "../files/types";
import { pruneResultFiles } from "../result-cache/result-cache";
import { ensureKeyCheck } from "../secrets/key-check";
import { resealConnectionSecrets, resealSignInProviders } from "../secrets/reseal";
import { closePruneDays, pruneQueryRuns } from "./query-run-prune";
import { databaseNow, type JobDefinition, runDueJobs, type TickResult } from "./runner";

export const HEARTBEAT = "heartbeat";
export const HOUSEKEEPING = "housekeeping";

/** Kind and schedule of each installation task. */
export const INSTALLATION_JOBS: readonly { kind: string; schedule: string }[] = [
  { kind: HEARTBEAT, schedule: "every 1m" },
  { kind: HOUSEKEEPING, schedule: "every 1h" },
];

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** How long each thing is kept before cleanup deletes it. */
export const RETENTION = {
  succeededRunsMs: 7 * DAY,
  failedRunsMs: 30 * DAY,
  /** Unaccepted invitations, counted from when they expired. */
  expiredInvitationsMs: 30 * DAY,
  /**
   * Agent keys that are no longer valid, counted from when they expired or were revoked (ADR 0259).
   */
  endedAgentGrantsMs: 30 * DAY,
  /** Leftovers of interrupted file writes. A write lasts seconds. */
  tempFilesMs: DAY,
  /**
   * Sessions that were born pending and did not become current (ADR 0112): a sign-in that was cut
   * between writing the row and activating it. Counted from when it was written. A sign-in
   * activates its row within the same request; a year (the longest maximum life that can be
   * configured) is a margin that no request reaches. That is assumed: if an activation arrived
   * after this cleanup, it does not find its row and the sign-in is rejected, without losing
   * anything.
   */
  pendingSessionsMs: SESSION_MAX_AGE_HOURS_LIMIT * HOUR,
  /**
   * Attempt counts (`auth_throttle`) without a current block, counted from their last attempt. It
   * has to be longer than the longest window of those who count (today, one hour): past that time
   * the row no longer adds to any series. The app checks that relation in its tests.
   */
  throttleMs: 2 * HOUR,
  /**
   * The run history (`query_run`), counted from when each one was noted. It is the default value;
   * the installation changes it with `QUERY_RUN_RETENTION_DAYS` (ADR 0043).
   */
  queryRunsMs: 90 * DAY,
  /**
   * Who opened each page and when (`page_open`, ADR 0401). The screen of use counts 30 days and
   * compares them with the 30 before; the last opening of each page stays, without its person.
   */
  pageOpensMs: 90 * DAY,
} as const;

export const heartbeatJob: JobDefinition = {
  kind: HEARTBEAT,
  maxDurationMs: 30_000,
  async run({ db }) {
    await db.execute(sql`select 1`);
  },
};

export interface HousekeepingResult {
  sessions: number;
  invitations: number;
  passwordResets: number;
  agentGrants: number;
  throttles: number;
  runs: number;
  cacheEntries: number;
  tempFiles: number;
  /** Files of large cache results that no longer have their entry (ADR 0041). */
  resultFiles: number;
  /** Run history rows that went past their retention (ADR 0043). */
  queryRuns: number;
  /** Notes of agent calls that went past their retention (ADR 0281). */
  agentCalls: number;
  /** Openings of pages that went past their retention (ADR 0401). */
  pageOpens: number;
}

export async function housekeeping(
  db: Database,
  cache: Cache | undefined,
  now: Date,
  files?: FileStore,
  queryRunsMs: number = RETENTION.queryRunsMs,
  logger?: Logger,
  signal?: AbortSignal,
): Promise<HousekeepingResult> {
  const before = (ms: number) => new Date(now.getTime() - ms);
  const pending = new Date(SESSION_PENDING_EXPIRES_AT_MS);
  const sessions = await db
    .delete(session)
    .where(
      and(
        lt(session.expiresAt, now),
        or(
          ne(session.expiresAt, pending),
          lt(session.createdAt, before(RETENTION.pendingSessionsMs)),
        ),
      ),
    )
    .returning({ id: session.id });
  const invitations = await db
    .delete(invitation)
    .where(
      and(
        isNull(invitation.acceptedAt),
        lt(invitation.expiresAt, before(RETENTION.expiredInvitationsMs)),
      ),
    )
    .returning({ id: invitation.id });
  // An expired link to change the password is good for nothing: it is deleted as soon as it
  // expires.
  const passwordResets = await db
    .delete(passwordReset)
    .where(lt(passwordReset.expiresAt, now))
    .returning({ id: passwordReset.id });
  // `least` skips nulls: the end is the revocation or the expiry, whichever happened first.
  const agentGrants = await db
    .delete(agentGrant)
    .where(
      lt(
        sql`least(${agentGrant.revokedAt}, ${agentGrant.expiresAt})`,
        before(RETENTION.endedAgentGrantsMs).toISOString(),
      ),
    )
    .returning({ id: agentGrant.id });
  // The public screens (signing in, asking for recovery) leave a row for each email and address
  // they try, whether the account exists or not. Without this the table would grow without a cap.
  const throttles = await pruneThrottle(db, before(RETENTION.throttleMs), now);
  const succeeded = await db
    .delete(jobRun)
    .where(
      and(eq(jobRun.status, "succeeded"), lt(jobRun.startedAt, before(RETENTION.succeededRunsMs))),
    )
    .returning({ id: jobRun.id });
  const failed = await db
    .delete(jobRun)
    .where(and(eq(jobRun.status, "failed"), lt(jobRun.startedAt, before(RETENTION.failedRunsMs))))
    .returning({ id: jobRun.id });
  // The abort signal reaches the batches: a run that the scheduler gave up as failed stops deleting
  // (ADR 0135).
  const pruneOptions = { ...(logger ? { logger } : {}), ...(signal ? { signal } : {}) };
  const queryRuns = await pruneQueryRuns(db, now, queryRunsMs, pruneOptions);
  const agentCalls = await pruneAgentActivity(db, now);
  const pageOpens = await prunePageOpens(db, before(RETENTION.pageOpensMs));
  // The days that already ended leave their audit row (one per day and per workspace, ADR 0116).
  await closePruneDays(db, now, pruneOptions);
  // The cache and the files go last: a cache that does not answer fails the run here, after what
  // only needs the database is done (ADR 0346).
  const cacheEntries = cache ? await cache.prune() : 0;
  const tempFiles = files?.prune ? await files.prune(before(RETENTION.tempFilesMs)) : 0;
  const resultFiles = cache && files ? await pruneResultFiles(cache, files) : 0;
  return {
    sessions: sessions.length,
    invitations: invitations.length,
    passwordResets: passwordResets.length,
    agentGrants: agentGrants.length,
    throttles,
    runs: succeeded.length + failed.length,
    cacheEntries,
    tempFiles,
    resultFiles,
    queryRuns,
    agentCalls,
    pageOpens,
  };
}

export function housekeepingJob(
  cache?: Cache,
  files?: FileStore,
  queryRunsMs: number = RETENTION.queryRunsMs,
): JobDefinition {
  return {
    kind: HOUSEKEEPING,
    maxDurationMs: 5 * 60_000,
    async run({ db, now, logger, signal }) {
      const removed = await housekeeping(db, cache, now, files, queryRunsMs, logger, signal);
      logger.info("jobs.housekeeping", { removed });
    },
  };
}

/** A task that the app adds to the installation's, with its schedule (ADR 0043). */
export interface AppJob {
  schedule: string;
  definition: JobDefinition;
}

export interface InstallationJobsOptions {
  cache?: Cache;
  files?: FileStore;
  /** How long the run history is kept. By default, `RETENTION.queryRunsMs`. */
  queryRunsMs?: number;
  /**
   * App tasks (prewarming, upload cleanup). They run through the same queue as the installation's:
   * `job` and `job_run`, with their exclusive take and their maximum time.
   */
  appJobs?: readonly AppJob[];
}

/** The definitions of the installation tasks, ready for the entry point. */
export function installationJobs(options: InstallationJobsOptions = {}): JobDefinition[] {
  return [
    heartbeatJob,
    housekeepingJob(options.cache, options.files, options.queryRunsMs),
    ...(options.appJobs ?? []).map((appJob) => appJob.definition),
  ];
}

/**
 * Leaves created the installation tasks that are missing. It can be called on each call to the
 * entry point: if they already exist it does nothing, and two calls at once leave a single row.
 */
export async function ensureInstallationJobs(
  db: Database,
  now: Date,
  appJobs: readonly AppJob[] = [],
): Promise<void> {
  const all = [
    ...INSTALLATION_JOBS,
    ...appJobs.map((appJob) => ({ kind: appJob.definition.kind, schedule: appJob.schedule })),
  ];
  for (const { kind, schedule } of all) {
    await db.execute(sql`
      insert into ${job} (id, kind, schedule, next_run_at)
      values (${uuidv7()}, ${kind}, ${schedule}, ${now.toISOString()}::timestamptz)
      on conflict (kind) where workspace_id is null do nothing`);
  }
}

export interface TickOptions extends InstallationJobsOptions {
  /** The stored secrets box. With it, each call leaves the check ready. */
  secretBox?: SecretBox;
  /** Time of the call. Without it, that of the database is used. */
  now?: Date;
  logger?: Logger;
}

async function resealBatch(db: Database, box: SecretBox, logger?: Logger): Promise<void> {
  try {
    const providers = await resealSignInProviders(db, box);
    if (providers.resealed > 0) logger?.info("secrets.sign_in_resealed", { ...providers });
    if (providers.failed > 0) logger?.warn("secrets.sign_in_reseal_failed", { ...providers });
    const result = await resealConnectionSecrets(db, box, { origin: "tick" });
    // Another instance has the turn of the batch: it will do it, or the next call.
    if (result.busy) return;
    if (result.resealed > 0) logger?.info("secrets.resealed", { ...result });
    if (result.failed > 0) logger?.warn("secrets.reseal_failed", { ...result });
  } catch (error) {
    logger?.error("secrets.reseal_error", { error });
  }
}

/** What each call to the tasks entry point does. */
export async function tick(db: Database, options: TickOptions = {}): Promise<TickResult> {
  const now = options.now ?? (await databaseNow(db));
  await ensureInstallationJobs(db, now, options.appJobs);
  if (options.secretBox) {
    const keyCheck = await ensureKeyCheck(db, options.secretBox);
    // The installation key does not open what it stored: it is reported on each call, without
    // stopping the tasks. The restore guide says what to do.
    if (keyCheck === "mismatch") options.logger?.error("secrets.key_mismatch");
    // With the right key, a batch of what was left sealed with a previous key moves to today's. A
    // failure here does not stop the tasks.
    else await resealBatch(db, options.secretBox, options.logger);
  }
  const run = { now, ...(options.logger ? { logger: options.logger } : {}) };
  const jobs: InstallationJobsOptions = {
    ...(options.cache ? { cache: options.cache } : {}),
    ...(options.files ? { files: options.files } : {}),
    ...(options.queryRunsMs === undefined ? {} : { queryRunsMs: options.queryRunsMs }),
    ...(options.appJobs ? { appJobs: options.appJobs } : {}),
  };
  return runDueJobs(db, installationJobs(jobs), run);
}
