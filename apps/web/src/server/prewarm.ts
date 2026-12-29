/**
 * Prewarming (F1 task 19, ADR 0043): recalculating the published version of a dataset, with its
 * default values, right after what was saved expires, without anyone asking for it.
 *
 * It runs through the installation queue (a `job` task, every minute) and through `runQuery`, the
 * only path that runs: with the actor of the person who turned on prewarming, read again on each
 * run, and with the same limits as the direct path, so that the key is the one a reader will ask
 * for. There is no system actor (ADR 0006): if that person is no longer a member, or can no longer
 * edit queries, the dataset is skipped and stays in the log.
 *
 * Each run checks, and only calculates if there is nothing current (`cache: "fill"`): a minute
 * without news leaves nothing in the history. What it does calculate is left with
 * `origin: "prewarm"`; that way a source schema change is also detected before a reader sees it
 * (ADR 0038). A failure (the source down, a value without a default) notes its failed run and waits
 * 15 minutes before trying again: a broken dataset does not fill the history.
 *
 * A dataset with a mandatory parameter without a default value in its published version is not
 * calculated (ADR 0116): there is no query, no failed run and it is looked at again in ten minutes,
 * with whatever is published then. The rule is that of `prewarm-rule.ts`, the same that rejects
 * turning it on; here it covers what was already on and what stops complying on publishing another
 * version. It stays on and doing nothing: on publishing a version with default values it comes back
 * on its own.
 */
import { type Actor, can, type Logger } from "@mixto/core";
import { type Database, dataset, findActor } from "@mixto/db";
import type { AppJob, JobDefinition } from "@mixto/platform";
import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { checkPrewarm } from "./prewarm-rule";
import { QueryPrewarmSkipped, type QueryRunDeps, runQuery } from "./query-run";

/** How often the task runs. */
export const PREWARM_SCHEDULE = "every 1m";
export const PREWARM_KIND = "query.prewarm";
/** How many datasets one run looks at. What is left is taken by the next. */
export const PREWARM_BATCH = 10;
/** How long a dataset that failed, that has no policy that saves or whose person cannot waits. */
const FAILED_BACKOFF_MS = 15 * 60_000;
const NO_CACHE_BACKOFF_MS = 10 * 60_000;
const NOT_ALLOWED_BACKOFF_MS = 60 * 60_000;
/** How long a dataset missing a default value waits (ADR 0116). */
const NEEDS_VALUES_BACKOFF_MS = 10 * 60_000;
/**
 * How many versions the task remembers as already warned (ADR 0116). Past the cap all are
 * forgotten: at most a warning per version is repeated, memory never grows without end.
 */
const ANNOUNCED_MAX = 10_000;
/** How long a dataset that was checked without news waits. */
const CHECK_EVERY_MS = 60_000;

export interface PrewarmResult {
  /** Datasets that were looked at. */
  checked: number;
  /** Those that were calculated again. */
  warmed: number;
  /** Those that had something current. */
  fresh: number;
  /** Those that were not calculated: their policy does not save, or their person no longer can. */
  skipped: number;
  failed: number;
}

interface Claimed {
  id: string;
  workspaceId: string;
  userId: string;
}

/**
 * Takes the datasets that are due, without stepping on another instance (`for update skip locked`),
 * and moves their next turn in the same transaction: two calls at once do not take the same one.
 */
async function claim(db: Database, now: Date, batch: number): Promise<Claimed[]> {
  return db.transaction(async (tx) => {
    const due = await tx
      .select({
        id: dataset.id,
        workspaceId: dataset.workspaceId,
        userId: dataset.prewarmUserId,
      })
      .from(dataset)
      .where(
        and(
          isNotNull(dataset.prewarmUserId),
          isNotNull(dataset.publishedVersionId),
          or(
            isNull(dataset.prewarmNextAt),
            sql`${dataset.prewarmNextAt} <= ${now.toISOString()}::timestamptz`,
          ),
        ),
      )
      .orderBy(sql`${dataset.prewarmNextAt} nulls first`)
      .limit(batch)
      .for("update", { skipLocked: true });
    const claimed = due.flatMap((row) =>
      row.userId === null ? [] : [{ id: row.id, workspaceId: row.workspaceId, userId: row.userId }],
    );
    if (claimed.length > 0) {
      await tx
        .update(dataset)
        .set({ prewarmNextAt: new Date(now.getTime() + CHECK_EVERY_MS) })
        .where(
          inArray(
            dataset.id,
            claimed.map((row) => row.id),
          ),
        );
    }
    return claimed;
  });
}

async function wait(db: Database, datasetId: string, until: Date): Promise<void> {
  await db.update(dataset).set({ prewarmNextAt: until }).where(eq(dataset.id, datasetId));
}

export async function runPrewarm(
  deps: QueryRunDeps,
  options: {
    now: Date;
    signal?: AbortSignal;
    batch?: number;
    logger?: Logger;
    /**
     * The published versions already warned that values are missing (`dataset:version`). The
     * warning comes out once per published version and not on every turn; without this it always
     * comes out.
     */
    announced?: Set<string>;
  },
): Promise<PrewarmResult> {
  const log = options.logger ?? deps.logger;
  const result: PrewarmResult = { checked: 0, warmed: 0, fresh: 0, skipped: 0, failed: 0 };
  const rows = await claim(deps.db, options.now, options.batch ?? PREWARM_BATCH);
  for (const row of rows) {
    if (options.signal?.aborted) break;
    result.checked += 1;
    const later = (ms: number) => new Date(options.now.getTime() + ms);
    let actor: Actor | null;
    try {
      actor = await findActor(deps.db, { userId: row.userId, workspaceId: row.workspaceId });
    } catch (error) {
      log.warn("query.prewarm.failed", { datasetId: row.id, error });
      result.failed += 1;
      continue;
    }
    if (
      actor === null ||
      !can(actor, "query.edit", { type: "query", workspaceId: row.workspaceId })
    ) {
      log.warn("query.prewarm.skipped", { datasetId: row.id, reason: "not_allowed" });
      result.skipped += 1;
      await wait(deps.db, row.id, later(NOT_ALLOWED_BACKOFF_MS));
      continue;
    }
    try {
      const check = await checkPrewarm(deps.db, {
        workspaceId: row.workspaceId,
        datasetId: row.id,
      });
      if (check.missing.length > 0) {
        result.skipped += 1;
        const announced = options.announced;
        const mark = `${row.id}:${check.versionId}`;
        if (announced === undefined || !announced.has(mark)) {
          if (announced !== undefined) {
            if (announced.size >= ANNOUNCED_MAX) announced.clear();
            announced.add(mark);
          }
          log.warn("query.prewarm.skipped", {
            datasetId: row.id,
            reason: "needs_values",
            parameters: check.missing,
          });
        }
        await wait(deps.db, row.id, later(NEEDS_VALUES_BACKOFF_MS));
        continue;
      }
      await runQuery(deps, actor, row.workspaceId, {
        target: { kind: "dataset", datasetId: row.id, source: "published" },
        params: undefined,
        origin: "prewarm",
        cache: "fill",
        signal: options.signal,
      });
      result.warmed += 1;
      log.info("query.prewarm.warmed", { datasetId: row.id });
    } catch (error) {
      if (error instanceof QueryPrewarmSkipped) {
        if (error.reason === "fresh") {
          result.fresh += 1;
        } else {
          result.skipped += 1;
          await wait(deps.db, row.id, later(NO_CACHE_BACKOFF_MS));
        }
        continue;
      }
      // The failed run was already left in the history (`runQuery`). Here it is only waited longer.
      result.failed += 1;
      log.warn("query.prewarm.failed", { datasetId: row.id, error });
      await wait(deps.db, row.id, later(FAILED_BACKOFF_MS)).catch(() => {});
    }
  }
  return result;
}

/** The queue task. `deps` is asked for on each run: the configuration is read again. */
export function prewarmJob(getDeps: () => QueryRunDeps): AppJob {
  // What was already warned lives in the process: after a restart the warning comes out again, one
  // per version.
  const announced = new Set<string>();
  const definition: JobDefinition = {
    kind: PREWARM_KIND,
    maxDurationMs: 4 * 60_000,
    async run({ now, signal, logger }) {
      const result = await runPrewarm(getDeps(), { now, signal, logger, announced });
      logger.info("query.prewarm.done", { ...result });
    },
  };
  return { schedule: PREWARM_SCHEDULE, definition };
}
