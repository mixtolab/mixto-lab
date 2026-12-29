/**
 * Entry point of the scheduled tasks. The installation scheduler (the system cron, that of the
 * platform or an external one) calls `POST /api/internal/tick` with the installation secret, as
 * often as it can; each call runs the due tasks.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { Logger, SecretBox } from "@mixto/core";
import type { Database } from "@mixto/db";
import type { Cache, FileStore } from "@mixto/platform";
import { type AppJob, type TickResult, tick } from "@mixto/platform";
import { sweepDeletingConnections } from "./connections";
import { sweepStaleUploads } from "./files";
import { sweepImageCopies } from "./page-images";
import { prewarmJob } from "./prewarm";
import { type QueryJobDeps, type QueryJobsResult, runQueryJobs } from "./query-jobs";
import { sweepSavedCopies } from "./saved-datasets";
import { convertSharedStore, reappearedFailure, STORE_CONVERSION_KIND } from "./store-conversion";

const BEARER = /^Bearer (.+)$/;

/**
 * Says whether the `authorization` header carries the tasks secret. It compares fingerprints of
 * equal length in constant time, so as not to give hints of the secret through how long the answer
 * takes.
 */
export function isTickAuthorized(header: string | null, secret: string): boolean {
  const given = header === null ? undefined : BEARER.exec(header)?.[1];
  if (given === undefined) return false;
  const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(digest(given), digest(secret));
}

/** What a task call answers: those of the installation and, apart, the long queries. */
export type TickResponse = TickResult & { queryJobs?: QueryJobsResult };

export type TickOutcome = { status: 401 } | { status: 200; result: TickResponse };

export interface TickDeps {
  db: Database;
  cache: Cache;
  /** So that the cleanup deletes leftovers of cut writes, if the store leaves them. */
  files?: FileStore;
  /** To have the check of the master key ready. */
  secretBox?: SecretBox;
  secret: string;
  logger: Logger;
  /** Time of the call. Without it that of the database is used; tests fix it. */
  now?: Date;
  /**
   * The long queries waiting in the queue (F1 task 11). Each call takes those that are due together
   * with the installation tasks, without some waiting for the others.
   */
  queryJobs?: () => QueryJobDeps;
  /** Days the run history is kept (`QUERY_RUN_RETENTION_DAYS`, ADR 0043). */
  queryRunRetentionDays?: number;
}

export const UPLOAD_SWEEP_KIND = "file_upload.sweep";
export const CONNECTION_DELETE_KIND = "connection.delete_pending";
export const IMAGE_COPY_SWEEP_KIND = "image_copy.sweep";
export const SAVED_COPY_SWEEP_KIND = "saved_copy.sweep";

/**
 * The app tasks that run through the same queue as those of the installation (ADR 0043):
 * prewarming, every minute; the cleanup of expired uploads, every hour; finishing the deletion of
 * the connections left "en borrado", every five minutes (ADR 0056); and the step of the file store
 * to the per-connection format, every hour (ADR 0064); and the cleanup of expired image copies,
 * every hour (ADR 0212); and that of the dataset copies nobody uses any more, every five minutes
 * (ADR 0269). They are built with what long queries need, which already brings the database, the
 * file store and the engine, and with the installation cache, where the entry of each copy lives.
 */
export function appJobsOf(queryJobs: () => QueryJobDeps, cache: Cache): AppJob[] {
  return [
    prewarmJob(queryJobs),
    {
      schedule: "every 5m",
      definition: {
        kind: CONNECTION_DELETE_KIND,
        maxDurationMs: 5 * 60_000,
        async run({ now, signal, logger }) {
          const deps = queryJobs();
          const swept = await sweepDeletingConnections(
            {
              db: deps.db,
              registry: deps.registry,
              files: deps.files,
              logger: deps.logger,
              ...(deps.store ? { store: deps.store } : {}),
            },
            { now, signal },
          );
          if (swept.finished > 0 || swept.failed > 0) {
            logger.info("connection.delete_swept", { ...swept });
          }
        },
      },
    },
    {
      schedule: "every 1h",
      definition: {
        kind: STORE_CONVERSION_KIND,
        maxDurationMs: 10 * 60_000,
        async run({ signal, logger }) {
          const deps = queryJobs();
          // Only a store that had the earlier format has something to move.
          const legacy = deps.store?.legacy;
          if (legacy === undefined) return;
          const converted = await convertSharedStore(
            { db: deps.db, legacy, registry: deps.registry, logger: deps.logger },
            { signal },
          );
          if (converted.workspaces > 0) {
            logger.info("materialization.convert_swept", { ...converted });
          }
          // The earlier code appeared again: the run is left failed, with the reason.
          const failure = reappearedFailure(converted);
          if (failure !== undefined) throw failure;
        },
      },
    },
    {
      schedule: "every 1h",
      definition: {
        kind: UPLOAD_SWEEP_KIND,
        maxDurationMs: 5 * 60_000,
        async run({ now, signal, logger }) {
          const deps = queryJobs();
          const swept = await sweepStaleUploads(
            {
              db: deps.db,
              files: deps.files,
              logger: deps.logger,
              now: () => now,
            },
            undefined,
            { signal },
          );
          logger.info("file_upload.swept", { ...swept });
        },
      },
    },
    {
      schedule: "every 1h",
      definition: {
        kind: IMAGE_COPY_SWEEP_KIND,
        maxDurationMs: 5 * 60_000,
        async run({ signal, logger }) {
          const swept = await sweepImageCopies({ cache, files: queryJobs().files }, signal);
          if (swept.deleted > 0) logger.info("image_copy.swept", { ...swept });
        },
      },
    },
    {
      schedule: "every 5m",
      definition: {
        kind: SAVED_COPY_SWEEP_KIND,
        maxDurationMs: 5 * 60_000,
        async run({ signal, logger }) {
          const { db, store } = queryJobs();
          if (store === undefined) return;
          const swept = await sweepSavedCopies({ db, store, logger }, { signal });
          if (swept.removed > 0 || swept.failed > 0) logger.info("saved_copy.swept", { ...swept });
        },
      },
    },
  ];
}

export async function handleTick(
  authorization: string | null,
  deps: TickDeps,
): Promise<TickOutcome> {
  if (!isTickAuthorized(authorization, deps.secret)) {
    deps.logger.warn("jobs.tick_unauthorized");
    return { status: 401 };
  }
  const [result, queryJobs] = await Promise.all([
    tick(deps.db, {
      cache: deps.cache,
      logger: deps.logger,
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.files ? { files: deps.files } : {}),
      ...(deps.secretBox ? { secretBox: deps.secretBox } : {}),
      ...(deps.queryRunRetentionDays === undefined
        ? {}
        : { queryRunsMs: deps.queryRunRetentionDays * 24 * 60 * 60_000 }),
      ...(deps.queryJobs ? { appJobs: appJobsOf(deps.queryJobs, deps.cache) } : {}),
    }),
    // A failure of the long queries does not take the installation tasks' answer away from them.
    deps.queryJobs
      ? runQueryJobs(deps.queryJobs()).catch((error: unknown) => {
          deps.logger.error("query.job.tick_failed", { error });
          return undefined;
        })
      : Promise.resolve(undefined),
  ]);
  deps.logger.info("jobs.tick", { ...result, ...(queryJobs ? { queryJobs } : {}) });
  return { status: 200, result: { ...result, ...(queryJobs ? { queryJobs } : {}) } };
}
