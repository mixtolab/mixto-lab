/**
 * Long queries through the queue (F1 task 11, ADR 0034).
 *
 * A query that does not fit inside a request is asked for apart: the request checks it (permission,
 * parameters, read only), leaves it in `query_job` and answers immediately with its number. The
 * queue runs it, which in this app is the task entry point (`/api/internal/tick`, ADR 0012): each
 * call takes what is pending and works on it. In server mode, also, the process itself takes it as
 * soon as it is asked for (`kickQueryJobs`), without waiting for the next call.
 *
 * What the queue does according to the source:
 * - **Source that knows how to launch jobs** (`async_jobs`, ADR 0022): one call launches it and
 *   saves its ticket; each following call asks whether it ended, and the one that sees it ended
 *   collects the result. No call lasts more than a few seconds: it serves in serverless with any
 *   maximum time per function. In server mode it stays waiting in the same process.
 * - **Source that does not** (Postgres, for example): the call that takes it runs it whole. The
 *   query cannot last longer than that call: the maximum time per function of the platform rules
 *   (ADR 0017), and one that goes past it is left failed as interrupted.
 *
 * The state lives in the database: what is shared between instances are rows with expiry, and
 * cancelling is a mark that whoever runs the query looks at. Nothing depends on the memory of a
 * process. The parameter values go sealed while the query waits or runs, and are deleted on
 * finishing. The result stays in the file store until it expires, and only whoever asked for it
 * sees it.
 */
import type { ConnectorSession, JobTicket } from "@mixto/connectors";
import {
  type Actor,
  AppError,
  assertCan,
  can,
  type DatasetColumn,
  datasetColumnSchema,
  ERROR_CODES,
  type ErrorCode,
  isAppError,
  isUuid,
  type PublicError,
  queryParameterSchema,
  toPublicError,
  uuidv7,
} from "@mixto/core";
import {
  connection,
  type DatabaseExecutor,
  findActor,
  type QueryJobStatus,
  type QueryOrigin,
  queryJob,
  queryRun,
  querySlot,
} from "@mixto/db";
import type { FileStore } from "@mixto/platform";
import {
  BATCH_ROWS,
  cancelledError,
  type LowerLimits,
  limitError,
  narrowLimits,
  type QueryLimits,
  withinTime,
} from "@mixto/query";
import { and, eq, inArray, isNotNull, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import {
  type AccessStamp,
  checkRunRequest,
  type DrivenSession,
  type DriverInput,
  isBackgroundRun,
  type QueryDriver,
  QueryRefreshSkipped,
  type QueryRunDeps,
  type QueryRunRequest,
  type QueryRunResponse,
  type QueryRunTarget,
  QuerySuspended,
  runQuery,
  SLOT_MARGIN_MS,
  sameAccessToday,
  stopSourceJob,
} from "./query-run";
import type { RefreshInput, RefreshState } from "./query-run-cache";
import {
  countedActive,
  familyFilter,
  refreshSignal,
  requestSignal,
  type SignalInput,
  takeOrder,
  writeSignal,
} from "./query-signal";
import {
  acquireSlot,
  callWaiting,
  inPersonLock,
  isDeadlock,
  isLockTimeout,
  lockPerson,
  SLOT_ISOLATION,
  type SlotBlock,
  slotById,
  slotExists,
  slotPolicyFor,
} from "./query-slots";

// ── What is saved ───────────────────────────────────────────────────────────────────

/**
 * The shape of the saved query. An instance that does not know it does not take it.
 *
 * - 1: that of task 11.
 * - 2: the dataset says where the text came from (`source`: the published version runs with the
 *   dataset policy; the draft is free SQL) and, if it is the published one, what columns that
 *   version saved. The data access contract asks for it (ADR 0032).
 * - 3: it carries what whoever asked accepted to read (`confirmRead`), for a connection with a
 *   warning threshold (ADR 0090). The threshold is looked at on running, with the estimate of that
 *   moment.
 * - 4: it may be the refresh of what expired for a cache key (`refresh`, ADR 0111): it runs through
 *   `cache: "refresh"`, saves in the cache and leaves no long query result. A request of shape 3 is
 *   read as "it is not a refresh".
 * - 5: it may carry the published page it was asked through (`page`, ADR 0183): the refresh of what
 *   expired that whoever only sees a page received is authorized through it, on being asked and
 *   again on running. A request of shape 4 is read without a page, the most closed: it asks for
 *   `query.edit`.
 * - 6: the target carries all its columns if some are calculated with a formula (`columns`, ADR
 *   0520): whoever runs it adds them to the rows. A request of shape 5 has none.
 */
export const QUERY_JOB_REQUEST_VERSION = 6;
/**
 * The shape of the saved result.
 *
 * - 1: that of task 11.
 * - 2: a sensitive column that arrives empty carries `masked`, and the result carries with what
 *   access decision it was built (`access`), so as not to deliver it if the rule changed (ADR
 *   0032).
 */
export const QUERY_JOB_RESULT_VERSION = 3;

const limitSchema = z.number().int().min(1).optional();

const storedLimitsSchema = z
  .strictObject({
    maxRows: limitSchema,
    timeoutMs: limitSchema,
    maxResultBytes: limitSchema,
    maxBytesRead: limitSchema,
  })
  .optional();

const storedRequestV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  target: z.strictObject({
    connectionId: z.string(),
    text: z.string(),
    parameters: z.array(queryParameterSchema),
    dataset: z.strictObject({ id: z.string(), version: z.number().int().nullable() }).nullable(),
  }),
  params: z.unknown().optional(),
  limits: storedLimitsSchema,
});

/** What shapes 2 and 3 share. */
const storedRequestFields = {
  target: z.strictObject({
    connectionId: z.string(),
    text: z.string(),
    parameters: z.array(queryParameterSchema),
    dataset: z
      .strictObject({
        id: z.string(),
        version: z.number().int().nullable(),
        source: z.enum(["draft", "published"]),
        published: z
          .strictObject({
            versionId: z.string(),
            columns: z.array(datasetColumnSchema.omit({ dateUnit: true })),
          })
          .nullable(),
      })
      .nullable(),
  }),
  params: z.unknown().optional(),
  limits: storedLimitsSchema,
};

const storedRequestV2Schema = z.strictObject({
  schemaVersion: z.literal(2),
  ...storedRequestFields,
});

/**
 * What whoever asked accepted to read: the bytes they saw, or `null` if they accepted without a
 * number.
 */
const confirmReadSchema = z.strictObject({ bytesRead: z.number().min(0).nullable() }).optional();

const storedRequestV3Schema = z.strictObject({
  schemaVersion: z.literal(3),
  ...storedRequestFields,
  confirmRead: confirmReadSchema,
});

const refreshSchema = z
  .strictObject({
    /** The cache key being refreshed (it is also in the `refresh_key` column). */
    key: z.string().regex(/^[0-9a-f]{64}$/),
    /** The limits whoever received the expired ran with: those of that key. */
    keyLimits: z.strictObject({
      maxRows: z.number().int().min(1),
      timeoutMs: z.number().int().min(1),
      maxResultBytes: z.number().int().min(1),
      maxBytesRead: z.number().min(1),
    }),
  })
  .optional();

const storedRequestV4Schema = z.strictObject({
  schemaVersion: z.literal(4),
  ...storedRequestFields,
  confirmRead: confirmReadSchema,
  refresh: refreshSchema,
});

const storedRequestV5Schema = z.strictObject({
  schemaVersion: z.literal(5),
  ...storedRequestFields,
  confirmRead: confirmReadSchema,
  refresh: refreshSchema,
  /** The published page it was asked through (ADR 0183). */
  page: z.strictObject({ pageId: z.string() }).optional(),
});

const storedRequestSchema = storedRequestV5Schema.extend({
  schemaVersion: z.literal(QUERY_JOB_REQUEST_VERSION),
  target: storedRequestFields.target.extend({
    columns: z.array(datasetColumnSchema.omit({ dateUnit: true })).optional(),
  }),
});
type StoredRequest = z.output<typeof storedRequestSchema>;

/**
 * Reads the saved query, of any known shape, and leaves it in today's. Shape 1 did not say whether
 * the text was that of the published version: it is read as free SQL, the most closed (it asks to
 * see the whole connection). No installation with the access contract wrote shape 1.
 *
 * Shapes 1 and 2 did not say what whoever asked accepted to read: they are read without
 * confirmation, the most closed. If the connection has a warning threshold today and the estimate
 * reaches it, that query does not run: it ends with `read_confirmation_required` and is asked for
 * again.
 */
export function readStoredRequest(value: unknown): StoredRequest {
  const v5 = storedRequestV5Schema.safeParse(value);
  if (v5.success) return { ...v5.data, schemaVersion: QUERY_JOB_REQUEST_VERSION };
  const v4 = storedRequestV4Schema.safeParse(value);
  if (v4.success) return { ...v4.data, schemaVersion: QUERY_JOB_REQUEST_VERSION };
  const v3 = storedRequestV3Schema.safeParse(value);
  if (v3.success) return { ...v3.data, schemaVersion: QUERY_JOB_REQUEST_VERSION };
  const v2 = storedRequestV2Schema.safeParse(value);
  if (v2.success) return { ...v2.data, schemaVersion: QUERY_JOB_REQUEST_VERSION };
  const v1 = storedRequestV1Schema.safeParse(value);
  if (!v1.success) return storedRequestSchema.parse(value);
  const { dataset, ...target } = v1.data.target;
  return {
    ...v1.data,
    schemaVersion: QUERY_JOB_REQUEST_VERSION,
    target: {
      ...target,
      dataset: dataset === null ? null : { ...dataset, source: "draft", published: null },
    },
  };
}

const storedResponseFields = {
  runId: z.string(),
  rows: z.array(z.array(z.unknown())),
  truncated: z.boolean(),
  truncatedBy: z.enum(["rows", "result_size"]).nullable(),
  origin: z.enum(["source", "cache"]),
  ageSeconds: z.number().nullable(),
  durationMs: z.number(),
};

const storedResultV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  response: z.strictObject({
    ...storedResponseFields,
    columns: z.array(z.strictObject({ name: z.string(), type: z.string() })),
  }),
});

const accessStampSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("dataset"), datasetId: z.string(), key: z.string().nullable() }),
  z.strictObject({ kind: z.literal("connection"), connectionId: z.string() }),
]);

const storedColumns = z.array(
  z.strictObject({ name: z.string(), type: z.string(), masked: z.literal(true).optional() }),
);

const storedResultV2Schema = z.strictObject({
  schemaVersion: z.literal(2),
  access: accessStampSchema,
  response: z.strictObject({ ...storedResponseFields, columns: storedColumns }),
});

const storedResultSchema = z.strictObject({
  schemaVersion: z.literal(QUERY_JOB_RESULT_VERSION),
  access: accessStampSchema,
  response: z.strictObject({
    ...storedResponseFields,
    columns: storedColumns,
    /** From when the saved copy it came from is, if it came from one (ADR 0269). */
    saved: z
      .strictObject({
        readAt: z.iso.datetime(),
        expectedSeconds: z.number().nullable(),
        late: z.boolean(),
      })
      .nullable(),
  }),
});
type StoredResult = z.output<typeof storedResultSchema>;

/**
 * Reads the saved result, of any known shape, and leaves it in today's. Shape 1 does not say with
 * what access decision it was built: it is treated as free SQL over its connection, and is
 * delivered only to whoever today sees the whole connection (without policies on it, to anyone, as
 * before). Shapes 1 and 2 are from before saved datasets: everything came from its source.
 */
export function readStoredResult(value: unknown, connectionId: string): StoredResult {
  const v2 = storedResultV2Schema.safeParse(value);
  if (v2.success) {
    return {
      schemaVersion: QUERY_JOB_RESULT_VERSION,
      access: v2.data.access,
      response: { ...v2.data.response, saved: null },
    };
  }
  const v1 = storedResultV1Schema.safeParse(value);
  if (!v1.success) return storedResultSchema.parse(value);
  return {
    schemaVersion: QUERY_JOB_RESULT_VERSION,
    access: { kind: "connection", connectionId },
    response: { ...v1.data.response, saved: null },
  };
}

/**
 * With what what is run is sealed: the workspace and the query. A copy sealed for another does not open.
 */
export const sealContext = (workspaceId: string, jobId: string) =>
  `query-job/${workspaceId}/${jobId}`;
const resultKey = (workspaceId: string, jobId: string) => `query-jobs/${workspaceId}/${jobId}.json`;

// ── Dependencies and times ─────────────────────────────────────────────────────────────

export interface QueryJobDeps extends QueryRunDeps {
  /** Where the result ends up. */
  files: FileStore;
  /** The maximum time of a long query, in milliseconds. */
  jobTimeoutMs: number;
  /** How long the result, and the trace of the query, are kept, in milliseconds. */
  resultTtlMs: number;
  /**
   * The process stays alive between calls (server mode): it can wait in memory for a source to
   * finish a job and take what is asked as soon as it arrives. In serverless it cannot.
   */
  resident: boolean;
  /** How often it asks the source whether it ended, while waiting in the process. */
  checkPollMs?: number;
  /**
   * How long a source is waited for to stop a job before going on without it. Without this value,
   * `STOP_GRACE_MS`. Only a test lowers it.
   */
  stopGraceMs?: number;
  /**
   * How many foreground long queries a person can have pending or running (ADR 0114). The refreshes
   * of what expired and the prewarming do not count: whoever looks at many expired datasets is not
   * left unable to ask for theirs. Without this value, no cap.
   */
  maxJobsPerPerson?: number;
}

/** How often whoever runs a query looks whether they asked to cancel it. */
export const CANCEL_POLL_MS = 1000;
/** How often a call that stays waiting asks whether the source finished its job. */
export const CHECK_POLL_MS = 2000;
/** When a call that does not stay waiting asks again. */
export const RECHECK_AFTER_MS = 5000;
/** When a query that found no slot in its connection is tried again. */
export const NO_SLOT_RETRY_MS = 3000;
/** What the slot in the connection lives extra, besides the query time. */
export const LEASE_GRACE_MS = 30_000;
/**
 * How long the taking of a query lives if nobody renews it (review). Whoever runs it renews it
 * while alive: a call that was cut is noticed in at most a minute, not at the end of the query
 * time.
 */
export const HEARTBEAT_LEASE_MS = 60_000;
/** The taking is renewed when it has less than this left: roughly every ten seconds. */
export const LEASE_RENEW_BELOW_MS = 50_000;
/** What a source is given to stop a job that went past its time. */
export const STOP_GRACE_MS = 10_000;
/** Queries that run whole inside a task call, at most. */
export const WHOLE_RUNS_PER_TICK = 1;
/** Jobs per call, whole or short, at most. */
export const JOBS_PER_TICK = 10;

const interval = (ms: number) =>
  sql`(${Math.max(0, Math.round(ms))}::bigint * interval '1 millisecond')`;

// ── What whoever asks sees ───────────────────────────────────────────────────────────

export interface QueryJobView {
  jobId: string;
  status: QueryJobStatus;
  /** Someone asked to cancel it and it has not finished stopping yet. */
  cancelRequested: boolean;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Until when the result is kept. */
  expiresAt: string | null;
  error: PublicError | null;
  result: QueryRunResponse | null;
}

type JobRow = typeof queryJob.$inferSelect;

const iso = (date: Date | null) => (date === null ? null : date.toISOString());

function viewOf(row: JobRow, result: QueryRunResponse | null): QueryJobView {
  const closed = row.status !== "queued" && row.status !== "running";
  return {
    jobId: row.id,
    status: row.status,
    cancelRequested: !closed && row.cancelRequestedAt !== null,
    createdAt: row.createdAt.toISOString(),
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
    expiresAt: iso(row.expiresAt),
    error: parseError(row.error),
    result,
  };
}

function parseError(value: unknown): PublicError | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const { code, message, details } = value as Record<string, unknown>;
  if (typeof code !== "string" || !(code in ERROR_CODES) || typeof message !== "string") {
    return null;
  }
  return {
    code: code as ErrorCode,
    message,
    ...(details !== null && typeof details === "object"
      ? { details: details as Record<string, unknown> }
      : {}),
  };
}

// ── Ask, look, cancel ─────────────────────────────────────────────────────────────

export interface QueryJobRequest {
  target: Exclude<QueryRunTarget, { kind: "stored" }>;
  /** The values, unchecked. */
  params: unknown;
  /** What whoever asks wants to lower of the limits. It never raises them. */
  limits?: LowerLimits | undefined;
  origin: QueryOrigin;
  /** What whoever asks accepted to read, if the connection has a warning threshold (ADR 0090). */
  confirmRead?: { bytesRead: number | null } | undefined;
  /**
   * The published page it is asked through (`QueryRunRequest.page`, ADR 0183). Only the refresh of
   * what expired for whoever only sees sets it: the long query route does not accept it.
   */
  page?: { pageId: string } | undefined;
}

/**
 * Asks for a long query. It checks the same as a run (permission, parameters, read-only filter): a
 * request that is not valid answers its error here, not when the queue gets to it.
 */
export async function submitQueryJob(
  deps: QueryJobDeps,
  actor: Actor,
  workspaceId: string,
  request: QueryJobRequest,
): Promise<QueryJobView> {
  // A long one is of whoever writes, as seeing it and cancelling it are: whoever only uses the data
  // runs what is published and waits for it (ADR 0393).
  const current = await findActor(deps.db, { userId: actor.userId, workspaceId });
  assertCan(current, "query.edit", { type: "query", workspaceId });
  const queued = await enqueue(deps, actor, workspaceId, request);
  if (queued.kind !== "queued") throw new AppError("internal", "The job was not saved");
  return viewOf(queued.row, null);
}

/**
 * How long the refresh of what expired waits for each lock of its request (the person's, its
 * connection's and the signal's, ADR 0118), at most. If one is not released in that stretch
 * (another is sharing out slots, changes the connection or writes the signal), the refresh is not
 * queued: `enqueue` answers `busy`, the cache answers `unavailable`, the expired keeps being
 * delivered and the next reader asks again. It never waits longer than this or leaves anything
 * halfway.
 */
export const REFRESH_LOCK_WAIT_MS = 250;

/**
 * How many refreshes of what expired a connection can have queued or running at once (ADR 0111,
 * "Changes from the review"): the same as those that can wait their turn in the short queue of the
 * connection (`QUERY_QUEUE_MAX`). At least one: with zero the option would deliver the expired
 * without ever refreshing it.
 */
export function refreshQueueMax(deps: Pick<QueryJobDeps, "concurrency">): number {
  return Math.max(1, deps.concurrency.maxWaiting);
}

export type Enqueued =
  | { kind: "queued"; row: JobRow }
  /** There is already a refresh of this key queued or running (the unique index said so). */
  | { kind: "duplicate" }
  /** The connection already has all the pending refreshes it admits. */
  | { kind: "full" }
  /**
   * A refresh that did not get in time (`REFRESH_LOCK_WAIT_MS`) the lock of the person, the
   * connection or the signal: nothing was left. It is said that way and not as another error (ADR
   * 0118).
   */
  | { kind: "busy" };

/**
 * Leaves the query in the queue. With `refresh` (ADR 0111) it is the refresh of a cache key: it
 * carries its key in the row, and if there is already a refresh of that key queued or running, the
 * unique index `query_job_refresh_pending_idx` rejects it and nothing is left (`duplicate`). The
 * database decides, also between instances and two requests at once: there is no separate marker.
 *
 * The pending refreshes of a connection have a cap (`refreshQueueMax`). Counting and inserting go
 * in a single transaction, under the lock of the connection row (the same `for no key update` the
 * slot sharing uses, ADR 0034): two requests at once, on two instances, queue up and the second
 * counts what the first left. That way the cap is never exceeded, not even at the edge. With the
 * cap met nothing is left (`full`).
 */
export async function enqueue(
  deps: QueryJobDeps,
  actor: Actor,
  workspaceId: string,
  request: QueryJobRequest,
  refresh?: { key: string; keyLimits: QueryLimits },
): Promise<Enqueued> {
  const { stored } = await checkRunRequest(deps, actor, workspaceId, request);
  // The requested limits are checked now, against the ceiling of long queries.
  narrowLimits({ ...deps.limits, timeoutMs: deps.jobTimeoutMs }, request.limits);
  const id = uuidv7();
  const { dataset, columns, ...rest } = stored;
  const withoutUnit = (all: readonly DatasetColumn[]) =>
    all.map(({ dateUnit: _unit, ...column }) => column);
  const body: StoredRequest = {
    schemaVersion: QUERY_JOB_REQUEST_VERSION,
    target: {
      ...rest,
      parameters: [...stored.parameters],
      ...(columns === undefined ? {} : { columns: withoutUnit(columns) }),
      dataset:
        dataset === null
          ? null
          : {
              ...dataset,
              published:
                dataset.published === null
                  ? null
                  : {
                      ...dataset.published,
                      columns: withoutUnit(dataset.published.columns),
                    },
            },
    },
    params: request.params,
    ...(request.limits === undefined ? {} : { limits: request.limits }),
    ...(request.confirmRead === undefined ? {} : { confirmRead: request.confirmRead }),
    ...(refresh === undefined ? {} : { refresh }),
    ...(request.page === undefined ? {} : { page: { pageId: request.page.pageId } }),
  };
  const sealed = await deps.box.seal(JSON.stringify(body), sealContext(workspaceId, id));
  const values = {
    id,
    workspaceId,
    userId: actor.userId,
    origin: request.origin,
    connectionId: stored.connectionId,
    request: sealed,
    requestVersion: QUERY_JOB_REQUEST_VERSION,
  };
  let queued: Enqueued;
  if (refresh === undefined) {
    const max = deps.maxJobsPerPerson;
    const insert = async (db: DatabaseExecutor): Promise<Enqueued> => {
      const [row] = await db.insert(queryJob).values(values).returning();
      if (row === undefined) throw new AppError("internal", "The job was not saved");
      return { kind: "queued", row };
    };
    queued =
      max === undefined
        ? await deps.db.transaction(async (tx) => {
            await lockPerson(tx, actor.userId);
            return insert(tx);
          }, SLOT_ISOLATION)
        : // Counting and inserting go in a transaction with the person lock (the same as the
          // slot sharing): two requests at once, on two instances, queue up and the second counts
          // what the first left. The cap is never exceeded, not even at the edge.
          await inPersonLock(deps.db, actor.userId, async (tx) => {
            const [open] = await tx
              .select({ count: sql<number>`count(*)::int` })
              .from(queryJob)
              .where(
                and(
                  eq(queryJob.userId, actor.userId),
                  inArray(queryJob.status, ["queued", "running"]),
                  isNull(queryJob.refreshKey),
                  sql`${queryJob.origin} <> 'prewarm'`,
                ),
              );
            if ((open?.count ?? 0) >= max) {
              throw new AppError("rate_limited", "You have too many long queries in progress", {
                details: { reason: "person_jobs_limit", maxJobsPerPerson: max },
              });
            }
            return insert(tx);
          });
    // The signal of its family, after committing the query and outside the person lock (ADR 0118,
    // second round, "The request and the signal"): if this query goes ahead of the one the signal had (a
    // foreground one ahead of a refresh, ADR 0111), the other stops holding here. The signal row is
    // one per family in the whole installation: waiting for it with the person taken left their other
    // requests behind the signal, and a request with quota came out `person_busy`. If it is not
    // written, the query is already saved and nothing is lost: each write builds the whole list from
    // the queue, and the next one includes it (the call this request wakes or, in serverless, the
    // next task call). Any error of that write is noted and the request answers with its query: it is
    // already committed, and answering an error would make one believe otherwise. The note carries
    // the class of the error, and one that is not an expired deadline goes as error, not as warning:
    // a programming error does not stay hidden behind a lock waited too long.
    try {
      await requestSignal(deps.db, await signalInputFor(deps, deps.db, stored.connectionId));
    } catch (error) {
      if (isLockTimeout(error)) {
        deps.logger.warn("query.job.signal_not_written", {
          jobId: id,
          errorClass: "lock_timeout",
          error,
        });
      } else {
        deps.logger.error("query.job.signal_not_written", {
          jobId: id,
          errorClass: "unexpected",
          error,
        });
      }
    }
  } else {
    const max = refreshQueueMax(deps);
    try {
      queued = await deps.db.transaction(async (tx): Promise<Enqueued> => {
        // First statement: it holds for everything that follows in the transaction (as in
        // `query-slots`).
        await tx.execute(
          sql`select set_config('lock_timeout', ${`${REFRESH_LOCK_WAIT_MS}ms`}, true)`,
        );
        // First the person and then the connection, like the sharing (ADR 0118): with the connection
        // taken, the signal written below can give this refresh its slot if it is its turn.
        await lockPerson(tx, actor.userId);
        const [owner] = await tx
          .select({ id: connection.id })
          .from(connection)
          .where(eq(connection.id, stored.connectionId))
          .for("no key update");
        if (!owner) throw new AppError("not_found", "Connection not found");
        // With the lock taken: what this statement counts already includes what whoever had it before
        // left.
        const [pending] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(queryJob)
          .where(
            and(
              eq(queryJob.connectionId, stored.connectionId),
              isNotNull(queryJob.refreshKey),
              inArray(queryJob.status, ["queued", "running"]),
            ),
          );
        if ((pending?.count ?? 0) >= max) return { kind: "full" };
        const [row] = await tx
          .insert(queryJob)
          .values({ ...values, refreshKey: refresh.key })
          .onConflictDoNothing()
          .returning();
        if (row === undefined) return { kind: "duplicate" };
        // The signal, the last lock, just before committing.
        await writeSignal(tx, {
          ...(await signalInputFor(deps, tx, stored.connectionId)),
          held: new Set([stored.connectionId]),
          lockConnection: false,
          renew: false,
        });
        return { kind: "queued", row };
      }, SLOT_ISOLATION);
    } catch (error) {
      // The whole transaction was undone: neither the query nor the signal were left halfway. A
      // lock not released in time or a deadlock (ADR 0118, "The order of the locks") answer
      // `busy`, never a raw error.
      if (isLockTimeout(error) || isDeadlock(error)) return { kind: "busy" };
      throw error;
    }
    if (queued.kind !== "queued") return queued;
  }
  deps.logger.info("query.job.queued", {
    jobId: id,
    workspaceId,
    origin: request.origin,
    refresh: refresh !== undefined,
  });
  kickQueryJobs(deps);
  return queued;
}

/**
 * How long is waited, after a refresh of a key ended, before launching another of the same one (ADR
 * 0111): at most one per minute per key, however it ended. It is a frequency limit, not a safety
 * one: without it, a source that is down would receive an attempt for each reader. If it is wrong,
 * it refreshes a little before or a little after: nothing is ever lost or damaged.
 */
export const REFRESH_COOLDOWN_MS = 60_000;

/**
 * Asks for the refresh of what expired for a key (ADR 0111): a long query in the name of whoever
 * received the expired, with their same values and limits. It never throws.
 *
 * - `started`: it was left in the queue.
 * - `pending`: there was already a refresh of this key queued or running (the unique index said
 *   so).
 * - `unavailable`: another ended less than `REFRESH_COOLDOWN_MS` ago, the connection already has
 *   all the pending refreshes it admits (`refreshQueueMax`), or it could not be asked for.
 */
export async function submitRefreshJob(
  deps: QueryJobDeps,
  input: RefreshInput,
): Promise<RefreshState> {
  try {
    // Before checking and sealing anything: is there already one queued or running, or did it end a
    // little while ago? It is only a look so as not to spend work on each reader; what decides that
    // only one remains is the unique index, on inserting (`enqueue`).
    const near = await deps.db
      .select({ status: queryJob.status })
      .from(queryJob)
      .where(
        and(
          eq(queryJob.workspaceId, input.workspaceId),
          eq(queryJob.refreshKey, input.key),
          or(
            inArray(queryJob.status, ["queued", "running"]),
            sql`${queryJob.finishedAt} > now() - ${interval(REFRESH_COOLDOWN_MS)}`,
          ),
        ),
      )
      .limit(5);
    if (near.some((job) => job.status === "queued" || job.status === "running")) return "pending";
    if (near.length > 0) return "unavailable";
    const queued = await enqueue(
      deps,
      input.actor,
      input.workspaceId,
      {
        target: { kind: "dataset", datasetId: input.datasetId, source: "published" },
        params: input.params,
        limits: input.limits,
        origin: input.origin,
        ...(input.page === undefined ? {} : { page: input.page }),
      },
      { key: input.key, keyLimits: input.limits },
    );
    if (queued.kind === "full") {
      deps.logger.info("query.refresh.queue_full", { datasetId: input.datasetId });
      return "unavailable";
    }
    if (queued.kind === "busy") {
      deps.logger.info("query.refresh.busy", { datasetId: input.datasetId });
      return "unavailable";
    }
    return queued.kind === "duplicate" ? "pending" : "started";
  } catch (error) {
    deps.logger.warn("query.refresh.submit_failed", { datasetId: input.datasetId, error });
    return "unavailable";
  }
}

async function findOwn(
  deps: QueryJobDeps,
  actor: Actor,
  workspaceId: string,
  jobId: string,
): Promise<JobRow> {
  if (!isUuid(jobId)) throw notFound();
  const [row] = await deps.db
    .select()
    .from(queryJob)
    .where(
      and(
        eq(queryJob.id, jobId),
        eq(queryJob.workspaceId, workspaceId),
        // The results depend on who asked (context variables): only that person sees them.
        eq(queryJob.userId, actor.userId),
        or(isNull(queryJob.expiresAt), sql`${queryJob.expiresAt} > now()`),
      ),
    );
  if (!row) throw notFound();
  return row;
}

const notFound = () => new AppError("not_found", "Query job not found");

/**
 * The person with their permissions of now, if they can still run queries. If not, their long
 * queries do not exist for them.
 */
async function assertStillQueries(
  deps: QueryJobDeps,
  actor: Actor,
  workspaceId: string,
): Promise<Actor> {
  const current = await findActor(deps.db, { userId: actor.userId, workspaceId });
  if (current === null || !can(current, "query.edit", { type: "query", workspaceId })) {
    throw notFound();
  }
  return current;
}

/** The state of a long query and, if it ended well, its result. Only for whoever asked for it. */
export async function getQueryJob(
  deps: QueryJobDeps,
  actor: Actor,
  workspaceId: string,
  jobId: string,
): Promise<QueryJobView> {
  // The result is authorized again on asking for it (review): whoever can no longer run queries
  // does not keep seeing what they asked for before. For that person it is as if it did not exist.
  const current = await assertStillQueries(deps, actor, workspaceId);
  await failAbandoned(deps);
  const row = await findOwn(deps, actor, workspaceId, jobId);
  if (row.status !== "succeeded") return viewOf(row, null);
  const file = await deps.files.get(resultKey(workspaceId, row.id));
  if (file === undefined) throw notFound();
  let stored: StoredResult;
  try {
    stored = readStoredResult(JSON.parse(new TextDecoder().decode(file)), row.connectionId);
  } catch {
    throw new AppError("internal", "The stored result cannot be read", {
      details: { reason: "unreadable_result" },
    });
  }
  // The result was built with the access decision of that moment. If the rule changed since then,
  // the person does not receive what was saved: they have to run again (ADR 0032, "For the tasks
  // that follow", task 11: whoever collects the result goes through the same decision).
  if (!(await sameAccessToday(deps, current, workspaceId, stored.access))) {
    throw new AppError("conflict", "The access rules changed since this query ran", {
      details: { reason: "access_changed" },
    });
  }
  // The columns and rows were already checked on saving them: here they are only given the shape.
  const { saved, ...response } = stored.response;
  return viewOf(row, {
    ...(response as Omit<QueryRunResponse, "expiresAt" | "stale" | "refresh" | "saved">),
    saved: saved === null ? null : { ...saved, readAt: new Date(saved.readAt) },
    expiresAt: null,
    // A long query never delivers the expired: what is theirs is always what it just read, or the
    // current.
    stale: false,
    refresh: null,
  });
}

/**
 * Asks to cancel a long query. If it has not started yet, it is cancelled at once. If it is
 * running, it is marked: whoever runs it looks at the mark (every second) and cuts it in the
 * source. Cancelling one that already ended does nothing.
 *
 * It asks the same as seeing it: whoever can no longer run queries does not find it. If they lose
 * the permission with one in the queue, it fails without touching the source on being authorized
 * again; one already running goes on until it ends or until its maximum time (ADR 0034).
 */
export async function cancelQueryJob(
  deps: QueryJobDeps,
  actor: Actor,
  workspaceId: string,
  jobId: string,
): Promise<QueryJobView> {
  await assertStillQueries(deps, actor, workspaceId);
  const row = await findOwn(deps, actor, workspaceId, jobId);
  if (row.status !== "queued" && row.status !== "running") return viewOf(row, null);
  // Not started and with nobody holding it: it is closed right here. If the signal had it, the list is
  // cut on its own at it (it is no longer pending) until whoever runs writes it again (ADR 0118). In
  // `read committed`, like all the queue transactions (ADR 0118, "The order of the locks"): not the
  // level the database brings by default.
  const closed = await deps.db.transaction(async (tx) => {
    const [done] = await closeAndRelease(
      tx,
      () =>
        tx
          .update(queryJob)
          .set(closedFields(deps, "cancelled"))
          .where(
            and(
              eq(queryJob.id, row.id),
              eq(queryJob.status, "queued"),
              or(isNull(queryJob.leaseUntil), sql`${queryJob.leaseUntil} < now()`),
            ),
          )
          .returning(),
      // A queued query has no slot; if a row with its number was left, it goes with it.
      (rows) => (rows.length > 0 ? [row.id] : []),
    );
    return done;
  }, SLOT_ISOLATION);
  if (closed) {
    wakeConnection(deps);
    deps.logger.info("query.job.cancelled", { jobId: row.id, state: "queued" });
    return viewOf(closed, null);
  }
  // Running, or taken an instant ago: it is marked and whoever has it is told. `run_after` brought
  // forward makes a long-job source see it on the next call.
  const [marked] = await deps.db
    .update(queryJob)
    .set({
      cancelRequestedAt: sql`coalesce(${queryJob.cancelRequestedAt}, now())`,
      runAfter: sql`now()`,
    })
    .where(and(eq(queryJob.id, row.id), inArray(queryJob.status, ["queued", "running"])))
    .returning();
  deps.logger.info("query.job.cancel_requested", { jobId: row.id });
  kickQueryJobs(deps);
  const [after] = marked
    ? [marked]
    : await deps.db.select().from(queryJob).where(eq(queryJob.id, row.id));
  if (!after) throw notFound();
  return viewOf(after, null);
}

// ── Close ─────────────────────────────────────────────────────────────────────────────

/** What stays in the row when the query ends, in any way. */
function closedFields(deps: QueryJobDeps, status: "succeeded" | "failed" | "cancelled") {
  return {
    status,
    request: null,
    ticket: null,
    leaseUntil: null,
    slotId: null,
    finishedAt: sql`now()`,
    expiresAt: sql`now() + ${interval(deps.resultTtlMs)}`,
  };
}

/**
 * Closes a query and releases its slot, in one transaction and in this order: the query first and
 * its slot after (ADR 0118). The step that takes the slot of a long query notes the query before
 * touching the slot row; with the order reversed, a close and a step at once would wait for each
 * other. `finish` and the cancellation use it.
 */
async function closeAndRelease<T>(
  tx: DatabaseExecutor,
  close: () => Promise<T>,
  slotIdsOf: (closed: T) => readonly (string | null)[],
): Promise<T> {
  const closed = await close();
  await releaseSlots(tx, slotIdsOf(closed));
  return closed;
}

/**
 * A slot was released or a query was closed: in server mode the runner is woken (ADR 0118). It goes
 * after committing the transaction that released. The signal is not written here: a query no longer
 * pending cuts the list on its own (nobody holds behind it), and whoever runs writes it again. It
 * never fails.
 */
function wakeConnection(deps: QueryJobDeps): void {
  callWaiting();
  kickQueryJobs(deps);
}

/**
 * Releases slots. It is given the transaction that closes the query: closing and releasing are a
 * single write. If the process dies between the two, the query would be closed and the slot without
 * an owner until it expired, taking a slot from the connection.
 */
async function releaseSlots(db: DatabaseExecutor, slotIds: readonly (string | null)[]) {
  const ids = slotIds.filter((id): id is string => id !== null);
  if (ids.length > 0) await db.delete(querySlot).where(inArray(querySlot.id, ids));
}

/**
 * Closes the query. Only if it is still running: one another call already gave as interrupted is
 * not rewritten as successful. If the race was lost, the result that was saved is deleted.
 */
async function finish(
  deps: QueryJobDeps,
  job: Claimed,
  status: "succeeded" | "failed" | "cancelled",
  extra: { error?: PublicError; resultKey?: string } = {},
): Promise<void> {
  // The slot is released even if another call closed the query: it is that of this call. The two
  // writes go in a transaction: either both stay, or neither (and the query stays open with its
  // slot noted, which is what the cleanup of the interrupted knows how to pick up).
  const closed = await deps.db.transaction(
    (tx) =>
      // Its slot carries the number of the query (ADR 0118); `slotId` is the same.
      closeAndRelease(
        tx,
        () =>
          tx
            .update(queryJob)
            .set({ ...closedFields(deps, status), ...extra })
            .where(and(eq(queryJob.id, job.id), eq(queryJob.status, "running")))
            .returning({ id: queryJob.id }),
        () => [job.slotId, job.id],
      ),
    SLOT_ISOLATION,
  );
  wakeConnection(deps);
  if (closed.length === 0) {
    deps.logger.warn("query.job.closed_elsewhere", { jobId: job.id, wanted: status });
    if (extra.resultKey !== undefined) {
      // Another call that collected the same job may have closed it with this same file: that is
      // its result and it is not deleted (review). Only what was left without an owner is deleted.
      const [now] = await deps.db
        .select({ resultKey: queryJob.resultKey })
        .from(queryJob)
        .where(eq(queryJob.id, job.id));
      if (now?.resultKey !== extra.resultKey) {
        await deps.files.delete(extra.resultKey).catch(() => {});
      }
    }
  }
}

/** What the history needs of a requested query that was closed without having run well. */
interface ClosedRun {
  id: string;
  workspaceId: string;
  userId: string;
  origin: QueryOrigin;
  connectionId: string;
  startedAt: Date | null;
  createdAt: Date;
}

/**
 * Leaves in the history a query that passed authorization and was closed without fully running (ADR
 * 0031, step 9: a row for each authorized run). Without the values or the dataset: the saved query
 * no longer has them.
 */
async function recordClosed(deps: QueryJobDeps, run: ClosedRun, error: PublicError) {
  const since = (run.startedAt ?? run.createdAt).toISOString();
  try {
    await deps.db
      .insert(queryRun)
      .values({
        id: run.id,
        workspaceId: run.workspaceId,
        userId: run.userId,
        origin: run.origin,
        connectionId: run.connectionId,
        status: "failed",
        fromCache: false,
        // With the database clock, like the instant it is counted from: that of this instance may
        // be ahead or behind.
        durationMs: sql`greatest(0, round(extract(epoch from (now() - ${since}::timestamptz)) * 1000))::int`,
        errorCode: error.code,
        error: error.details ?? null,
      })
      .onConflictDoNothing();
  } catch (insertError) {
    deps.logger.error("query.job.record_failed", { jobId: run.id, error: insertError });
  }
}

/**
 * The queries that ran whole in a call that was cut: they are not launched again. Whoever ran them
 * renewed their taking; if they stopped doing so, it was cut.
 *
 * Its slot in the connection is not released immediately: the source may go on with the query up to
 * its maximum time (in Postgres, `statement_timeout`), even if nobody waits for the result. It
 * stays occupied until that moment and goes away on its own (review).
 */
async function failAbandoned(deps: QueryJobDeps): Promise<number> {
  const lost = and(
    eq(queryJob.status, "running"),
    isNull(queryJob.ticket),
    sql`${queryJob.leaseUntil} < now()`,
  );
  const lostRows = (db: DatabaseExecutor) =>
    db
      .select({
        id: queryJob.id,
        workspaceId: queryJob.workspaceId,
        userId: queryJob.userId,
        origin: queryJob.origin,
        connectionId: queryJob.connectionId,
        startedAt: queryJob.startedAt,
        createdAt: queryJob.createdAt,
        slotId: queryJob.slotId,
        deadlineAt: queryJob.deadlineAt,
      })
      .from(queryJob)
      .where(lost);
  // The cheap question, outside a transaction: almost always there is none.
  if ((await lostRows(deps.db)).length === 0) return 0;
  const error: PublicError = {
    code: "conflict",
    message: "The query was interrupted before it finished",
    details: { reason: "abandoned" },
  };
  // Close and release (or shorten) the slot, in one transaction. The rows are read again inside and
  // with their lock: the slot released is the one they have noted on closing, not the one they had on
  // asking.
  //
  // It skips those another has taken (ADR 0118, "The order of the locks"): it takes several rows,
  // and two calls at once (two instances) could take them in different orders and wait for each
  // other. A lost one another has (whoever closes it, or another call that gives it as lost) is
  // looked at on the next call. In `read committed`, like all the queue transactions.
  const { before, rows } = await deps.db.transaction(async (tx) => {
    const locked = await lostRows(tx).for("update", { of: queryJob, skipLocked: true });
    const done = await tx
      .update(queryJob)
      .set({ ...closedFields(deps, "failed"), error })
      .where(
        and(
          lost,
          inArray(
            queryJob.id,
            locked.map((row) => row.id),
          ),
        ),
      )
      .returning({ id: queryJob.id });
    const closedNow = new Set(done.map((row) => row.id));
    for (const row of locked) {
      if (!closedNow.has(row.id) || row.slotId === null) continue;
      if (row.deadlineAt === null) {
        // It did not get to have a set time: the source did not get to receive it.
        await releaseSlots(tx, [row.slotId]);
      } else {
        await tx
          .update(querySlot)
          .set({
            expiresAt: sql`least(${querySlot.expiresAt}, ${row.deadlineAt.toISOString()}::timestamptz + ${interval(SLOT_MARGIN_MS)})`,
          })
          .where(eq(querySlot.id, row.slotId));
      }
    }
    return { before: locked, rows: done };
  }, SLOT_ISOLATION);
  const closed = new Set(rows.map((row) => row.id));
  for (const row of before) if (closed.has(row.id)) await recordClosed(deps, row, error);
  if (closed.size > 0) wakeConnection(deps);
  if (rows.length > 0) deps.logger.warn("query.job.abandoned", { jobs: rows.map((row) => row.id) });
  return rows.length;
}

// ── The queue ────────────────────────────────────────────────────────────────────────────

interface Claimed {
  id: string;
  workspaceId: string;
  userId: string;
  connectionId: string;
  connectorId: string;
  origin: QueryOrigin;
  request: string | null;
  ticket: JobTicket | null;
  slotId: string | null;
  createdAt: Date;
  startedAt: Date | null;
  deadlineAt: Date | null;
  cancelRequested: boolean;
  /** It is the refresh of what expired for a cache key (background). */
  refresh: boolean;
  queryMaxConcurrent: number | null;
  /**
   * It stays waiting in the same process, or releases the call between one question and another.
   */
  whole: boolean;
}

export interface QueryJobsResult {
  claimed: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  /**
   * They will go on in another call: the source is still working, or the connection had no slot.
   */
  waiting: number;
  abandoned: number;
  expired: number;
}

export interface RunQueryJobsOptions {
  /** How many whole queries this call takes, at most. */
  maxWhole?: number;
  /** How many attempts this call makes, at most (it counts those that find no slot). */
  maxTotal?: number;
}

function isAsync(deps: QueryJobDeps, connectorId: string): boolean {
  return deps.registry.get(connectorId)?.manifest.capabilities.includes("async_jobs") ?? false;
}

/** The installed connectors that launch jobs in the source (`async_jobs`). */
function asyncConnectorIds(deps: QueryJobDeps): string[] {
  return deps.registry
    .list()
    .filter((manifest) => manifest.capabilities.includes("async_jobs"))
    .map((manifest) => manifest.id);
}

/** What whoever writes the signal of a connection's family needs (ADR 0118, second round). */
async function signalInputFor(
  deps: QueryJobDeps,
  exec: DatabaseExecutor,
  connectionId: string,
): Promise<SignalInput> {
  const [owner] = await exec
    .select({ connectorId: connection.connectorId })
    .from(connection)
    .where(eq(connection.id, connectionId));
  return signalInput(
    deps,
    owner !== undefined && isAsync(deps, owner.connectorId) ? "async" : "whole",
  );
}

function signalInput(deps: QueryJobDeps, family: "whole" | "async"): SignalInput {
  return {
    family,
    install: deps.concurrency,
    asyncConnectorIds: asyncConnectorIds(deps),
    requestVersion: QUERY_JOB_REQUEST_VERSION,
  };
}

/**
 * Takes what is pending: two instances at once do not take the same one. The queries that run whole
 * and those of sources that launch jobs are looked for apart (review): many whole ones waiting do
 * not leave without a turn the others, which only ask for a few seconds per call. In each family,
 * the queries a person asked for go before the refreshes of what expired.
 */
async function claim(
  deps: QueryJobDeps,
  want: {
    family: "whole" | "async";
    /** Only what a person asked for, only the refreshes of what expired, or both. */
    kind: "foreground" | "background" | "any";
    limit: number;
    /**
     * The active ones of the signal, with the last taking seen on them on choosing them: they are
     * taken first, even if their next attempt has not arrived yet (their slot is waiting for it),
     * but only while nobody has taken them again since then (`Elected`).
     */
    elected?: Elected;
  },
): Promise<Claimed[]> {
  const asyncIds = asyncConnectorIds(deps);
  if (want.limit <= 0 || (want.family === "async" && asyncIds.length === 0)) return [];
  // In `read committed`, like all the queue transactions (ADR 0118, "The order of the locks"):
  // each statement sees what the others committed, and `skip locked` skips what is taken.
  return deps.db.transaction(async (tx) => {
    const pending = async (family: "whole" | "async", limit: number) => {
      const preferred = electedSql(want.elected);
      const claimable = and(
        or(
          eq(queryJob.status, "queued"),
          // A source that launched its job: it is followed on each call.
          and(eq(queryJob.status, "running"), isNotNull(queryJob.ticket)),
        ),
        preferred === undefined
          ? sql`${queryJob.runAfter} <= now()`
          : or(sql`${queryJob.runAfter} <= now()`, preferred),
        or(isNull(queryJob.leaseUntil), sql`${queryJob.leaseUntil} < now()`),
        sql`${queryJob.requestVersion} <= ${QUERY_JOB_REQUEST_VERSION}`,
        familyFilter(connection.connectorId, family, asyncIds),
        want.kind === "foreground"
          ? isNull(queryJob.refreshKey)
          : want.kind === "background"
            ? isNotNull(queryJob.refreshKey)
            : undefined,
      );
      // The order of the taking (`takeOrder`, the same with which the signal is written): by turns
      // between people (ADR 0114), and what a person asked for before the refreshes of what expired
      // (ADR 0111, "Changes from the review"). "Has gone longest without one of theirs being taken" is
      // measured with the last taking (`claimed_at`), whether it found a slot or not: with the first
      // one, a query that goes back to the queue without a slot kept its place forever (review).
      // `for update` does not admit a window in the same query: the candidates are chosen first, with
      // slack in case another instance already took one, and then they are taken with a lock.
      const candidates = await tx
        .select({ id: queryJob.id })
        .from(queryJob)
        .innerJoin(connection, eq(connection.id, queryJob.connectionId))
        .where(claimable)
        .orderBy(
          // First the active one of the signal (ADR 0118): it is the only one that holds a slot, and
          // that slot waits for it. Without this, with more queries without a slot than attempts per
          // call, the one that does have a slot was left behind those that do not, and the slot stayed
          // empty.
          ...(preferred === undefined ? [] : [sql`(${preferred}) desc`]),
          ...takeOrder(tx, family, asyncIds),
        )
        .limit(Math.max(limit * 4, limit + 20));
      const rank = new Map(candidates.map((candidate, index) => [candidate.id, index]));
      const ranked = [...rank.keys()];
      // Only what is going to be taken is locked: in batches, in the order of the turns, of as many
      // as are missing. With a lock over all the candidates, another call at once (another
      // instance, or the one that starts on asking for a query) skipped them all and took nothing,
      // even if there was plenty of work (review). What another call already has is skipped, and it
      // goes on with the candidates that come next.
      const locked: {
        job: typeof queryJob.$inferSelect;
        connectorId: string;
        queryMaxConcurrent: number | null;
      }[] = [];
      for (let from = 0; from < ranked.length && locked.length < limit; ) {
        const batch = ranked.slice(from, from + (limit - locked.length));
        from += batch.length;
        const rows = await tx
          .select({
            job: queryJob,
            connectorId: connection.connectorId,
            queryMaxConcurrent: connection.queryMaxConcurrent,
          })
          .from(queryJob)
          .innerJoin(connection, eq(connection.id, queryJob.connectionId))
          .where(and(inArray(queryJob.id, batch), claimable))
          .for("update", { of: queryJob, skipLocked: true });
        locked.push(...rows.sort((a, b) => (rank.get(a.job.id) ?? 0) - (rank.get(b.job.id) ?? 0)));
      }
      return locked;
    };
    const rows = await pending(want.family, want.limit);

    const taken: Claimed[] = [];
    for (const { job, connectorId, queryMaxConcurrent } of rows) {
      // A short taking, which whoever runs it renews while alive (review).
      await tx
        .update(queryJob)
        .set({
          status: "running",
          leaseUntil: sql`now() + ${interval(HEARTBEAT_LEASE_MS)}`,
          startedAt: sql`coalesce(${queryJob.startedAt}, now())`,
          // The last taking, whether it finds a slot or not: it is what orders the turns between
          // people. Always greater than the previous one of the same query, even if two transactions
          // start in the same microsecond or the database clock goes back: that way a new taking never
          // leaves the same value, and the condition of the chosen one (`electedSql`) is exact. The row
          // already has a lock.
          claimedAt: sql`greatest(now(), ${queryJob.claimedAt} + interval '1 microsecond')`,
        })
        .where(eq(queryJob.id, job.id));
      taken.push({
        id: job.id,
        workspaceId: job.workspaceId,
        userId: job.userId,
        connectionId: job.connectionId,
        connectorId,
        origin: job.origin,
        request: job.request,
        ticket: job.ticket === null ? null : (job.ticket as JobTicket),
        slotId: job.slotId,
        createdAt: job.createdAt,
        startedAt: job.startedAt,
        deadlineAt: job.deadlineAt,
        cancelRequested: job.cancelRequestedAt !== null,
        refresh: job.refreshKey !== null,
        queryMaxConcurrent,
        whole: !isAsync(deps, connectorId),
      });
    }
    return taken;
  }, SLOT_ISOLATION);
}

/**
 * The active ones a call chose on writing the signal: their number and their last taking (`claimed_at`
 * in microseconds, as exact text; `null` if never taken) as it saw it on choosing it.
 */
type Elected = ReadonlyMap<string, string | null>;

/**
 * The condition of a chosen one that nobody took again since it was chosen: its `claimed_at` is still
 * the one seen on it. Each taking leaves it strictly greater than the previous one (`claim`), so the
 * equality does not depend on two takings falling in different microseconds. If this same call tried
 * it and it went back to the queue without a slot, or if another instance took it meanwhile, it is no
 * longer preferred: it goes by its turn and its `run_after`, like all. Without chosen ones,
 * `undefined`.
 */
function electedSql(elected: Elected | undefined): SQL | undefined {
  if (elected === undefined || elected.size === 0) return undefined;
  return or(
    ...[...elected].map(([id, claimedMicros]) =>
      and(
        eq(queryJob.id, id),
        claimedMicros === null
          ? isNull(queryJob.claimedAt)
          : sql`(extract(epoch from ${queryJob.claimedAt}) * 1000000)::bigint = ${claimedMicros}::bigint`,
      ),
    ),
  );
}

/** How long each request of the queue lasts, for the log and for the task call. */
type Outcome = "succeeded" | "failed" | "cancelled" | "waiting";

/** Deletes what expired: rows, and their results from the store. */
async function removeExpired(deps: QueryJobDeps): Promise<number> {
  const rows = await deps.db
    .delete(queryJob)
    .where(and(isNotNull(queryJob.expiresAt), lt(queryJob.expiresAt, sql`now()`)))
    .returning({ resultKey: queryJob.resultKey });
  for (const row of rows) {
    if (row.resultKey !== null) await deps.files.delete(row.resultKey).catch(() => {});
  }
  return rows.length;
}

let lastOrphanSweep = 0;
const ORPHAN_SWEEP_EVERY_MS = 10 * 60_000;

/**
 * Result files whose row no longer exists (the connection was deleted, and with it its queries). It
 * is checked every ten minutes at most.
 */
async function removeOrphans(deps: QueryJobDeps): Promise<void> {
  if (Date.now() - lastOrphanSweep < ORPHAN_SWEEP_EVERY_MS) return;
  lastOrphanSweep = Date.now();
  const files = await deps.files.list("query-jobs/");
  const byId = new Map(
    files.flatMap((file) => {
      const id = /([0-9a-f-]{36})\.json$/.exec(file.key)?.[1];
      return id === undefined ? [] : [[id, file.key] as const];
    }),
  );
  if (byId.size === 0) return;
  const alive = await deps.db
    .select({ id: queryJob.id })
    .from(queryJob)
    .where(inArray(queryJob.id, [...byId.keys()]));
  const aliveIds = new Set(alive.map((row) => row.id));
  for (const [id, key] of byId) if (!aliveIds.has(id)) await deps.files.delete(key).catch(() => {});
}

/**
 * What each task call does with the long queries.
 *
 * It changes "one whole query per call" of ADR 0034 (ADR 0118): a call runs at most `maxWhole` whole
 * queries (one, by default), but an attempt that finds no slot in its connection does not count as
 * that run: the call goes on with the next candidate, in the order of the turns, until one runs, there
 * are no more, or the attempts reach `maxTotal` (`JOBS_PER_TICK`, counting also the sources with
 * jobs). An attempt never waits for a slot inside the call.
 *
 * - On starting, it writes and renews the signal of each family (ADR 0118, second round) and the
 *   active one is tried first: it is the only one that holds a slot, and that slot waits for it.
 * - The refreshes have their own attempt: first what a person asked for, with at most one attempt less
 *   than the cap; if no foreground one ran, the refresh stretch follows with what is left (always one,
 *   at least). If a foreground one ran, the refreshes wait for the next call (ADR 0111).
 * - As soon as it decided its attempts (each one took its slot or was left without it), and before
 *   waiting for them to run, it writes the signal again for the next chance. In server mode, if an
 *   active one was left and something ran, it wakes another runner to take it.
 */
export async function runQueryJobs(
  deps: QueryJobDeps,
  options: RunQueryJobsOptions = {},
): Promise<QueryJobsResult> {
  const result: QueryJobsResult = {
    claimed: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    waiting: 0,
    abandoned: await failAbandoned(deps),
    expired: 0,
  };
  const maxWhole = options.maxWhole ?? WHOLE_RUNS_PER_TICK;
  const maxTotal = options.maxTotal ?? JOBS_PER_TICK;
  const families: ("whole" | "async")[] =
    asyncConnectorIds(deps).length > 0 ? ["whole", "async"] : ["whole"];
  /**
   * Writes and renews the signal of the families; returns their active ones. It never throws.
   * `attempted`: those this call tried and found no slot in their connection.
   */
  const signal = async (attempted?: ReadonlySet<string>): Promise<Elected> => {
    const active = new Map<string, string | null>();
    for (const family of families) {
      try {
        const written = await refreshSignal(deps.db, { ...signalInput(deps, family), attempted });
        // Only the one that holds for whoever reads: with the last one without `last_granted`, nobody
        // keeps a slot for it, and preferring it would pass it ahead of the turns without the reason
        // of the exception to P4 (ADR 0118).
        const counted = countedActive(written);
        if (counted !== null) active.set(counted.id, counted.claimedMicros);
      } catch (error) {
        // Without a new signal, the previous one expires on its own: nothing holds longer than its
        // validity.
        deps.logger.warn("query.job.signal_not_written", { family, error });
      }
    }
    return active;
  };
  const elected = await signal();
  const done: Promise<Outcome>[] = [];
  /** Those this call tried and found no slot in their connection. */
  const connectionFull = new Set<string>();
  /**
   * Runs a query: says right away whether it took a slot (or was closed), without waiting for it to
   * end.
   */
  const run = (job: Claimed): Promise<boolean> => {
    result.claimed += 1;
    let slotted: () => void = () => {};
    const hasSlot = new Promise<boolean>((resolve) => {
      slotted = () => resolve(true);
    });
    const outcome = work(deps, job, slotted, (block) => {
      if (block === "connection") connectionFull.add(job.id);
    })
      .catch((error: unknown): Outcome => {
        // Something unexpected (the database, the store): the taking expires on its own and is
        // resolved like any cut call. It is not lost in silence.
        deps.logger.error("query.job.work_failed", { jobId: job.id, error });
        return "waiting";
      })
      .then((value) => {
        result[value] += 1;
        return value;
      });
    done.push(outcome);
    // It ran if it took its slot or if it was closed without it (cancelled, unreadable): both
    // things spend the run of the call, as before. Without a slot is not running.
    return Promise.race([hasSlot, outcome.then((value) => value !== "waiting")]);
  };
  const wholeLimit = Math.min(maxWhole, maxTotal);
  // The sources that launch jobs ask for a few seconds per call: they go apart, and at once.
  const asyncRows = await claim(deps, {
    family: "async",
    kind: "any",
    // An attempt is left for the whole queries. With a single attempt in total (the runner that
    // starts on asking for a query), the whole ones go first and the sources with jobs, if there was
    // none (below).
    limit: maxTotal - (wholeLimit > 0 ? 1 : 0),
    elected,
  });
  const attemptsLeft = maxTotal - asyncRows.length;
  /** What ran in the call, between the two families. */
  let ranTotal = 0;
  const whole = async () => {
    if (wholeLimit <= 0) return;
    let attempts = 0;
    let ran = 0;
    // While no foreground one has run, an attempt is left for the refreshes (if the cap allows it
    // and the whole runs do not ask for it all). As soon as one runs, the call already used its run
    // and the refreshes wait: the reserved attempt is no longer needed.
    const reserved = () => (ran === 0 && attemptsLeft > wholeLimit && attemptsLeft >= 2 ? 1 : 0);
    // A single order of candidates: first the active one of the signal (whether foreground or
    // refresh: its slot waits for it), then the foreground and lastly the refreshes.
    for (const [kind, reserve] of [
      ["any", reserved],
      ["background", () => 0],
    ] as const) {
      if (ran >= wholeLimit) break;
      while (ran < wholeLimit && attempts < attemptsLeft - reserve()) {
        // They are taken in as many as are left to run, at once; those that find no slot are
        // replenished with the following ones, without going past the attempts that fit.
        const batch = await claim(deps, {
          family: "whole",
          kind,
          limit: Math.min(wholeLimit - ran, attemptsLeft - reserve() - attempts),
          elected,
        });
        if (batch.length === 0) break;
        attempts += batch.length;
        // Without a slot is not running: the call goes on with the next candidates.
        const decided = await Promise.all(batch.map(run));
        ran += decided.filter(Boolean).length;
      }
      // If one ran, the call already used its whole run.
      if (ran > 0) break;
    }
    ranTotal += ran;
    // Without any whole one to try, the attempt that was left goes to the sources with jobs.
    if (attempts === 0) {
      const spare = await claim(deps, {
        family: "async",
        kind: "any",
        limit: attemptsLeft,
        elected,
      });
      ranTotal += (await Promise.all(spare.map(run))).filter(Boolean).length;
    }
  };
  const decidedAsync = Promise.all(asyncRows.map(run)).then((decided) => {
    ranTotal += decided.filter(Boolean).length;
  });
  await Promise.all([decidedAsync, whole()]);
  // The attempts decided, and before waiting for them to run: the signal for the next chance.
  const next = await signal(connectionFull);
  // In server mode, the next chance is another runner: if something ran and an active one was left,
  // it is woken now (if there are no free runners, the wake is left pending).
  if (ranTotal > 0 && next.size > 0) kickQueryJobs(deps);
  await Promise.all(done);
  // What expired is cleaned after working, so as not to delay what waits.
  result.expired = await removeExpired(deps).catch(() => 0);
  await removeOrphans(deps).catch(() => {});
  return result;
}

// ── In the process, without waiting for the task call ──────────────────────────────────

/** How many calls of its own run at once in this process. */
let inFlight = 0;
const MAX_LOCAL_RUNS = 8;
/**
 * Someone asked to wake the runner with `MAX_LOCAL_RUNS` busy (ADR 0118, second round). The first one
 * to end, after subtracting itself, calls again: the wake is not lost.
 */
let wakePending = false;
/** Those waiting for the process to have no calls of its own running (`localRunsIdle`). */
const idleWaiters = new Set<() => void>();

/**
 * It is fulfilled when the process has no call of its own running or a wake pending. It serves to
 * shut down the process without cutting them, and for tests so as not to leave work to the next one.
 */
export function localRunsIdle(): Promise<void> {
  if (inFlight === 0 && !wakePending) return Promise.resolve();
  return new Promise<void>((resolve) => {
    idleWaiters.add(resolve);
  });
}

/**
 * In server mode the process stays alive after responding: it takes what was asked immediately. In
 * serverless what runs after responding is cut, so the next task call takes it. It never throws.
 */
export function kickQueryJobs(deps: QueryJobDeps): void {
  if (!deps.resident) return;
  if (inFlight >= MAX_LOCAL_RUNS) {
    wakePending = true;
    return;
  }
  inFlight += 1;
  void runQueryJobs(deps, { maxWhole: 1, maxTotal: 1 })
    .catch((error: unknown) => deps.logger.error("query.job.kick_failed", { error }))
    .finally(() => {
      inFlight -= 1;
      if (wakePending) {
        wakePending = false;
        kickQueryJobs(deps);
      }
      if (inFlight === 0 && !wakePending) {
        for (const resolve of [...idleWaiters]) resolve();
        idleWaiters.clear();
      }
    });
}

// ── Work a query ──────────────────────────────────────────────────────────────

function isCancelled(error: unknown): boolean {
  return isAppError(error) && error.details.reason === "cancelled";
}

/** The error of the query deadline (`limitError("timeout", "time", …)`). */
function isTimeLimit(error: unknown): boolean {
  return isAppError(error) && error.code === "source_error" && error.details.limit === "time";
}

function isSuspended(error: unknown): boolean {
  return error instanceof Error && error.name === "QuerySuspended";
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

async function openRequest(deps: QueryJobDeps, job: Claimed): Promise<StoredRequest> {
  if (job.request === null) throw new AppError("internal", "The query job has no request");
  const text = await deps.box.open(job.request, sealContext(job.workspaceId, job.id));
  return readStoredRequest(JSON.parse(text));
}

/**
 * Works a taken query. `onSlot` is called as soon as it has its slot (before running it): the call
 * writes the signal of the next chance without waiting for the query to end. `onNoSlot` is called
 * if it goes back to the queue without a slot, with the reason: if it was its connection, the
 * signal the call writes leaves the refresh granted (ADR 0118, second round).
 */
async function work(
  deps: QueryJobDeps,
  job: Claimed,
  onSlot: () => void = () => {},
  onNoSlot: (block: SlotBlock) => void = () => {},
): Promise<Outcome> {
  const log = deps.logger.child({ jobId: job.id, workspaceId: job.workspaceId });
  /**
   * Whether in this call the query reached whoever drives its source, which stops what belongs to
   * it.
   */
  const driven = { reached: false };
  /**
   * The query is closed and its job goes on in the source without anyone going to collect it:
   * whoever asked for it lost the permission or access, or the dataset was deleted, between
   * launching and collecting. It is stopped, instead of letting it run up to its own time
   * (integration review).
   */
  const stopOrphan = async (): Promise<void> => {
    if (job.ticket === null || driven.reached) return;
    const stopped = await stopSourceJob(
      deps,
      { workspaceId: job.workspaceId, connectionId: job.connectionId, ticket: job.ticket },
      deps.stopGraceMs ?? STOP_GRACE_MS,
    );
    log.info("query.job.orphan_stopped", { stopped });
  };
  const fail = async (error: PublicError, record = false): Promise<Outcome> => {
    await finish(deps, job, "failed", { error });
    // It passed authorization on being asked for: if it did not get to run well, the history counts
    // it.
    if (record) await recordClosed(deps, job, error);
    log.warn("query.job.failed", { error });
    await stopOrphan();
    return "failed";
  };

  // Cancelled before the source knew of it: there is nothing to stop.
  if (job.cancelRequested && job.ticket === null) {
    await finish(deps, job, "cancelled");
    log.info("query.job.cancelled", { state: "before_start" });
    return "cancelled";
  }

  let request: StoredRequest;
  try {
    request = await openRequest(deps, job);
  } catch (error) {
    log.error("query.job.unreadable_request", { error });
    return fail(
      {
        code: "internal",
        message: "The stored request cannot be read",
        details: { reason: "unreadable_request" },
      },
      true,
    );
  }
  // The time of the whole query: the ceiling of the long ones, or less if whoever asked lowered it.
  const totalMs = Math.min(deps.jobTimeoutMs, request.limits?.timeoutMs ?? deps.jobTimeoutMs);

  // The slot in the connection. A query that already launched its job in the source keeps it, if
  // its row is still there: one that expired or was emptied (migration 0034 empties the slots) no
  // longer belongs to anyone, and going on without a slot would exceed the connection cap (ADR
  // 0114).
  let slot =
    job.slotId !== null && (await slotExists(deps.db, job.slotId))
      ? slotById(deps.db, job.slotId, () => kickQueryJobs(deps))
      : null;
  if (slot === null) {
    const policy = slotPolicyFor(deps.concurrency, job.queryMaxConcurrent);
    const why: { block: SlotBlock } = { block: "connection" };
    slot = await acquireSlot(deps.db, job.connectionId, policy, {
      userId: job.userId,
      // What the query can last in the source, plus a margin: no more (review), no less.
      holdMs: totalMs + LEASE_GRACE_MS + SLOT_MARGIN_MS,
      wait: false,
      background: job.refresh || isBackgroundRun(job.origin),
      // Its turn is that of when it was asked (ADR 0114), and its slot carries its number. It does
      // not wait inside the call: without a slot, it leaves without leaving anything written. If it
      // is the active one of the signal, whoever waits in the direct queue already left it the slot
      // (ADR 0118, second round).
      turn: { id: job.id, arrivedAt: job.createdAt },
      afterRelease: () => kickQueryJobs(deps),
      // Taking the slot and noting it on the query, in a single transaction. It goes before
      // touching the slot row: query → slot, the order in which `finish` closes a query, so the two
      // cannot wait for each other.
      onTaken: async (tx, slotId) => {
        await tx.update(queryJob).set({ slotId }).where(eq(queryJob.id, job.id));
      },
      explain: (block) => {
        why.block = block;
      },
      logger: log,
    });
    if (slot === null) {
      // Without a slot: it stays in the queue. It does not wait inside the call.
      // How long it has waited is asked of the database, which is who noted when it was asked: with
      // the clock of an instance ahead or behind, it was given up too early or too late.
      const [age] = await deps.db
        .select({
          waitedTooLong: sql<boolean>`${queryJob.createdAt} < now() - ${interval(deps.jobTimeoutMs)}`,
        })
        .from(queryJob)
        .where(eq(queryJob.id, job.id));
      if (age?.waitedTooLong === true) {
        return fail(
          {
            code: "rate_limited",
            message:
              why.block === "person"
                ? "You stayed over your limit of running queries for too long"
                : "The connection stayed busy for too long",
            details: { reason: why.block === "person" ? "person_busy" : "connection_busy" },
          },
          true,
        );
      }
      await deps.db
        .update(queryJob)
        .set({
          status: "queued",
          leaseUntil: null,
          // Without a slot: if it pointed to one that no longer exists, it stops pointing to it.
          slotId: null,
          runAfter: sql`now() + ${interval(NO_SLOT_RETRY_MS)}`,
        })
        .where(and(eq(queryJob.id, job.id), eq(queryJob.status, "running")));
      onNoSlot(why.block);
      return "waiting";
    }
  }
  // From here on, closing the query releases this slot.
  job.slotId = slot.id;
  onSlot();

  // Cancel: the row is looked at every second, wherever the request comes from. The same turn
  // renews the taking and cuts the query if another call closed it.
  const controller = new AbortController();
  const asyncSource = isAsync(deps, job.connectorId);
  // A source that already launched its job has to be stopped from inside: there the mark is seen.
  if (job.cancelRequested && !(asyncSource && job.ticket !== null)) controller.abort();
  const watcher = watchJob(deps, job.id, controller);
  /**
   * Whether the query was already passed to the engine, which leaves its own trace in the history.
   */
  let handedOver = false;

  try {
    // When it is cut by time is set the first time it has a slot, not while it waits for one.
    const [timing] = await deps.db
      .update(queryJob)
      .set({
        slotId: slot.id,
        deadlineAt: sql`coalesce(${queryJob.deadlineAt}, now() + ${interval(totalMs)})`,
      })
      .where(eq(queryJob.id, job.id))
      .returning({
        remainingMs: sql<number>`floor(extract(epoch from (${queryJob.deadlineAt} - now())) * 1000)::bigint`,
        /** What it has been since it started, in this or in earlier calls. */
        priorMs: sql<number>`floor(extract(epoch from (now() - ${queryJob.startedAt})) * 1000)::bigint`,
      });
    const remainingMs = Math.max(0, Number(timing?.remainingMs ?? totalMs));

    const actor = await findCurrentActor(deps, job);
    if (actor === null) {
      await watcher.stop();
      return await fail({ code: "forbidden", message: "Not allowed: query.edit" });
    }

    const priorMs = Math.max(0, Number(timing?.priorMs ?? 0));
    // A source that already launched its job and went past its time needs a few seconds to stop it.
    const limits: LowerLimits = {
      ...request.limits,
      timeoutMs: Math.max(
        job.ticket === null ? 1 : (deps.stopGraceMs ?? STOP_GRACE_MS),
        remainingMs,
      ),
    };
    /** With what access decision it ran: it goes with the result (ADR 0032, task 11). */
    const ran: { access?: AccessStamp } = {};
    const runRequest: QueryRunRequest = {
      // What was checked on asking for it. The access decision is taken again on running, with
      // whoever asked as they are today, the same as through the direct path.
      target: { kind: "stored", stored: request.target },
      params: request.params,
      limits,
      // The warning threshold of the connection is looked at on running: without what whoever asked
      // accepted, a query whose estimate reaches it does not run (ADR 0090).
      confirmRead: request.confirmRead,
      // The page it was asked through (ADR 0183): the engine checks again, with today's page, that
      // its published version declares the dataset.
      ...(request.page === undefined ? {} : { page: request.page }),
      origin: job.origin,
      signal: controller.signal,
      runId: job.id,
      slot,
      background: true,
      priorMs,
      onAccess: (stamp) => {
        ran.access = stamp;
      },
      // A query that already launched its job in the source in another call does not go through the
      // cache: what it collects cannot be tied to the invalidation generation of now, and a saved
      // result would not stop the job that keeps running (ADR 0041).
      ...(job.ticket !== null
        ? { cache: "off" as const }
        : request.refresh === undefined
          ? {}
          : {
              // The refresh of what expired (ADR 0111): it saves under the key of whoever received
              // it.
              cache: "refresh" as const,
              cacheKeyLimits: request.refresh.keyLimits,
            }),
      ...(asyncSource
        ? { driver: asyncDriver(deps, job, controller.signal, { remainingMs, totalMs }, driven) }
        : {}),
    };
    const jobDeps: QueryRunDeps = {
      ...deps,
      limits: { ...deps.limits, timeoutMs: deps.jobTimeoutMs },
    };

    handedOver = true;
    const response = await runQuery(jobDeps, actor, job.workspaceId, runRequest);
    if (request.refresh !== undefined) {
      // What mattered was already left in the cache: there is no long query result to save and
      // nobody to collect it.
      await watcher.stop();
      await finish(deps, job, "succeeded");
      log.info("query.job.refreshed", { rows: response.rows.length });
      return "succeeded";
    }
    // Without the decision it is not known whom to deliver it to later: it is not saved.
    const { access } = ran;
    if (access === undefined) {
      throw new AppError("internal", "The query ran without its access stamp");
    }
    const key = resultKey(job.workspaceId, job.id);
    // How long the cache holds (`expiresAt`) is not of this result: the long query keeps its own
    // for `QUERY_JOB_RESULT_HOURS`. Without that field the file keeps the usual shape.
    const { expiresAt: _cacheExpiry, stale: _stale, refresh: _refresh, ...kept } = response;
    const body = JSON.stringify({
      schemaVersion: QUERY_JOB_RESULT_VERSION,
      access,
      response: kept,
    });
    await deps.files.put(key, new TextEncoder().encode(body));
    await watcher.stop();
    await finish(deps, job, "succeeded", { resultKey: key });
    log.info("query.job.succeeded", { rows: response.rows.length });
    return "succeeded";
  } catch (error) {
    // What follows writes the final state: the turn of the row must no longer touch it.
    await watcher.stop();
    if (error instanceof QueryRefreshSkipped) {
      // Another refreshes this key, there is already something current or what was asked is no
      // longer of that key: it was not necessary. It is not a failure or leaves a trace in the
      // history.
      await finish(deps, job, "succeeded");
      log.info("query.job.refresh_skipped", { reason: error.reason });
      return "succeeded";
    }
    if (isSuspended(error)) {
      // It goes on in the source: it is asked again on the next call, with the same slot.
      await deps.db
        .update(queryJob)
        .set({ leaseUntil: null, runAfter: sql`now() + ${interval(RECHECK_AFTER_MS)}` })
        .where(and(eq(queryJob.id, job.id), eq(queryJob.status, "running")));
      return "waiting";
    }
    if (isCancelled(error)) {
      await finish(deps, job, "cancelled");
      log.info("query.job.cancelled", { state: "running" });
      // Cancelled before reaching whoever drives the source (on opening the session, for example).
      await stopOrphan();
      return "cancelled";
    }
    if (!handedOver && !isAppError(error)) {
      // Something unexpected between taking the slot and running (the database, for example): it is
      // closed and the slot released instead of leaving it taken until it expires (review).
      log.error("query.job.start_failed", { error });
      return fail(
        {
          code: "internal",
          message: "The query could not start",
          details: { reason: "start_failed" },
        },
        true,
      );
    }
    return fail(toPublicError(error));
  } finally {
    await watcher.stop();
  }
}

function findCurrentActor(deps: QueryJobDeps, job: Claimed): Promise<Actor | null> {
  return findActor(deps.db, { userId: job.userId, workspaceId: job.workspaceId });
}

interface JobWatcher {
  /** Stops looking, and waits for the turn in course to end. */
  stop(): Promise<void>;
}

/**
 * Looks at the row every second while the query runs (review):
 * - if they asked to cancel it, or if another call closed it or it no longer exists (its connection
 *   was deleted), it activates the signal of whoever runs it: the query is cut in the source
 *   instead of going on for nobody;
 * - if the taking has little left, it renews it. That way a live call never loses its query, and
 *   one that was cut is noticed in at most `HEARTBEAT_LEASE_MS`.
 */
function watchJob(deps: QueryJobDeps, jobId: string, controller: AbortController): JobWatcher {
  let stopped = false;
  let current: Promise<void> | null = null;
  const look = async () => {
    const [row] = await deps.db
      .select({
        status: queryJob.status,
        cancelAt: queryJob.cancelRequestedAt,
        renew: sql<boolean>`${queryJob.leaseUntil} < now() + ${interval(LEASE_RENEW_BELOW_MS)}`,
      })
      .from(queryJob)
      .where(eq(queryJob.id, jobId));
    if (stopped) return;
    // Another call closed it, or it no longer exists: it is cut.
    if (row?.status !== "running") {
      if (!controller.signal.aborted) controller.abort();
      return;
    }
    // They asked to cancel it: it is cut, and it keeps being renewed while it stops in the source.
    if (row.cancelAt !== null && !controller.signal.aborted) controller.abort();
    if (row.renew === true) {
      await deps.db
        .update(queryJob)
        .set({ leaseUntil: sql`now() + ${interval(HEARTBEAT_LEASE_MS)}` })
        .where(
          and(
            eq(queryJob.id, jobId),
            eq(queryJob.status, "running"),
            isNotNull(queryJob.leaseUntil),
          ),
        );
    }
  };
  const timer = setInterval(() => {
    if (stopped || current !== null) return;
    current = look()
      .catch(() => {})
      .finally(() => {
        current = null;
      });
  }, CANCEL_POLL_MS);
  timer.unref();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await current;
    },
  };
}

// ── Sources that launch jobs and are collected later ───────────────────────────────────

/**
 * How it runs against a source with `async_jobs`: it launches the job and saves its ticket (only
 * the first time), asks whether it ended, and hands the engine the session from which it collects
 * the result. It does not run: the engine reads that session with `executeQuery`, the same path of
 * limits and normalization, and with the access decision of whoever asked (ADR 0032). If the source
 * is still working, in a process that does not stay alive it releases the call (`QuerySuspended`)
 * and another follows it; in one that does, it waits.
 */
function asyncDriver(
  deps: QueryJobDeps,
  job: Claimed,
  signal: AbortSignal,
  time: { remainingMs: number; totalMs: number },
  driven: { reached: boolean },
): QueryDriver {
  const deadline = performance.now() + time.remainingMs;
  const left = () => Math.max(0, deadline - performance.now());
  const stopGraceMs = deps.stopGraceMs ?? STOP_GRACE_MS;
  return async (input: DriverInput): Promise<DrivenSession> => {
    // From here on, stopping the source job belongs to this driver.
    driven.reached = true;
    const { session, query, limits } = input;
    const { start, check, collect, stop } = session;
    if (!start || !check || !collect || !stop) {
      throw new AppError("internal", "The connector does not run jobs", {
        details: { reason: "async_jobs_missing" },
      });
    }
    let ticket = job.ticket;

    /**
     * A call to the source with the job deadline, like the direct path (`withinTime`). It stops
     * being waited for when the deadline expires or on cancelling, whether or not the connector
     * answers, and the signal it receives is activated in both cases. If the deadline was already
     * running, what was spent is discounted and the error still says the whole time of the query.
     */
    const within = <T>(
      work: (call: { signal: AbortSignal }) => Promise<T>,
      late: (value: T) => void = () => {},
    ): Promise<T> =>
      withinTime(
        time.totalMs,
        signal,
        (callSignal) => work({ signal: callSignal }),
        late,
        time.totalMs - left(),
      );

    /**
     * Stops the job in the source, waiting at most `stopGraceMs`: a connector that does not answer
     * on stopping does not leave the query hanging, and the connection slot is released all the
     * same. What was not stopped in time runs up to the deadline it was given on launching it.
     */
    const stopSource = async (current: JobTicket) => {
      // A job that already ended is not an error.
      await withinTime(
        stopGraceMs,
        undefined,
        (stopSignal) => stop.call(session, current, { signal: stopSignal }),
        () => {},
      ).catch(() => {});
    };

    if (ticket === null) {
      if (input.capabilities.includes("estimate") && session.estimate !== undefined) {
        const estimator = session.estimate;
        const estimate = await within((call) =>
          estimator.call(session, { sql: query.sql, params: query.params }, call),
        );
        const estimated =
          typeof estimate.bytesRead === "number" &&
          Number.isFinite(estimate.bytesRead) &&
          estimate.bytesRead >= 0
            ? estimate.bytesRead
            : null;
        if (estimated !== null && estimated > limits.maxBytesRead) {
          throw limitError("limit_exceeded", "bytes_read", limits.maxBytesRead);
        }
        // The warning threshold of the connection (ADR 0090): before launching the job in the
        // source.
        input.confirmRead(estimated);
      }
      ticket = await within(
        (call) =>
          start.call(
            session,
            {
              sql: query.sql,
              params: query.params,
              limits: {
                // The cap the engine would ask for: without a cap if there is a row filter, which
                // otherwise would cut those the person does receive (ADR 0032).
                maxRows: input.sourceMaxRows,
                maxBatchRows: Math.min(BATCH_ROWS, input.sourceMaxRows),
                timeoutMs: Math.max(1, Math.ceil(left())),
                maxBytesRead: limits.maxBytesRead,
              },
            },
            call,
          ),
        // It stopped being waited for and the connector delivered its ticket late: nobody saved it,
        // and nobody else is going to stop it. It is stopped here, with a new session (that of this
        // query was already closed).
        (lateTicket) => {
          void stopSourceJob(
            deps,
            { workspaceId: job.workspaceId, connectionId: job.connectionId, ticket: lateTicket },
            stopGraceMs,
          );
        },
      );
      const saved = await deps.db
        .update(queryJob)
        .set({ ticket })
        .where(and(eq(queryJob.id, job.id), eq(queryJob.status, "running")))
        .returning({ id: queryJob.id });
      // Another call closed it while it was being launched: the job just launched is nobody's.
      if (saved.length === 0) {
        await stopSource(ticket);
        throw cancelledError();
      }
    }

    for (;;) {
      if (signal.aborted || job.cancelRequested) {
        await stopSource(ticket);
        throw cancelledError();
      }
      if (left() <= 0) {
        await stopSource(ticket);
        throw limitError("timeout", "time", time.totalMs);
      }
      let state: Awaited<ReturnType<typeof check>>;
      try {
        state = await within((call) => check.call(session, ticket, call));
      } catch (error) {
        // They cancelled or the deadline expired while it was being asked: the source job is
        // stopped. Any other error is the source's and goes its way.
        if (signal.aborted) {
          await stopSource(ticket);
          throw cancelledError();
        }
        if (isTimeLimit(error)) await stopSource(ticket);
        throw error;
      }
      if (state === "done") break;
      if (!deps.resident) throw new QuerySuspended();
      await pause(Math.min(deps.checkPollMs ?? CHECK_POLL_MS, left()), signal);
    }

    // The engine reads from here with `executeQuery`, with the access decision of whoever asked.
    const current = ticket;
    const collected: ConnectorSession = {
      close: () => session.close(),
      execute: (request, callOptions) =>
        collect.call(session, current, { limits: request.limits }, callOptions),
    };
    return {
      session: collected,
      // It was already estimated on launching: on collecting it is not estimated again.
      capabilities: [],
      limits: { ...limits, timeoutMs: Math.max(1, Math.ceil(left())) },
    };
  };
}
