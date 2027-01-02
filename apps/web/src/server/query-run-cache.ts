/**
 * Step 5 of the engine (ADR 0031): look in the cache, and if there is nothing, let a single
 * instance go to the source. It is the only place where `runQuery` touches the result cache; the
 * key and the policy are in `query-cache.ts` and the storage and the wait, in `@mixto/platform`.
 *
 * Nothing here takes a permission from anyone: it is reached with the access decision already taken
 * (the fingerprint brings it) and with `query.edit` already checked. Each request, also the one
 * that takes what another left, notes its own run in the history and checks the schema (ADR 0038).
 */
import { type Actor, AppError, type Logger } from "@mixto/core";
import type { Database, QueryOrigin } from "@mixto/db";
import { cancelledError, type QueryLimits, type QueryResult } from "@mixto/query";
import {
  type CacheContext,
  type CachedReading,
  cacheContextOf,
  type Epochs,
  expiryOf,
  fromStored,
  type QueryCacheDeps,
  queryCacheDigest,
  readEpochs,
  type StoredQueryResult,
  toStored,
} from "./query-cache";
import { QueryRefreshSkipped } from "./query-refresh-skipped";

/**
 * Who refreshes what expired ("serve and refresh", ADR 0111). Without this the expired is not
 * delivered: nobody would refresh it, and serving it without refreshing it would be serving old
 * data up to their cap.
 */
export interface RefreshQueue {
  /**
   * Asks for a key whose result was delivered expired to be calculated again, in the name of
   * whoever received it and with the same values and limits. It never throws: whatever goes wrong
   * is `unavailable`.
   */
  submit(input: RefreshInput): Promise<RefreshState>;
  /**
   * Whether what a source that launches jobs (`async_jobs`) refreshes gets to be saved: only in
   * server mode, where the queue waits in the same process. In serverless the queue looks at the
   * cache in the call that launches the job and never saves (ADR 0041, "Integration with tasks
   * 11 and 17"): there the refresh would be charged in the source without refreshing anything, and
   * the expired is not delivered.
   */
  asyncSourcesStore: boolean;
}

export interface RefreshInput {
  actor: Actor;
  workspaceId: string;
  datasetId: string;
  /** The cache key (its digest) to refresh. It identifies the refresh: one per key. */
  key: string;
  /** The values that were asked for, unchecked, as they arrived. */
  params: unknown;
  /** The limits whoever received the expired ran with: they are those of the key. */
  limits: QueryLimits;
  origin: QueryOrigin;
  /**
   * The published page through which whoever only sees received the expired (ADR 0183): the refresh
   * is authorized through it, like their read. Without it, the refresh asks for `query.edit`.
   */
  page?: { pageId: string } | undefined;
}

/**
 * What happened with the refresh on delivering the expired: this request launched it (`started`),
 * there was already one queued or running (`pending`), or it could not be done (`unavailable`: the
 * queue did not accept it, or another ended less than a minute ago).
 */
export type RefreshState = "started" | "pending" | "unavailable";

export interface CachePlan {
  deps: QueryCacheDeps;
  key: { workspaceId: string; digest: string };
  expiresOf: (storedAt: Date) => Date | null;
  /**
   * How long after expiring what was saved is delivered, and the most that what is saved lives in
   * the cache (ADR 0111). Zero: the expired is neither delivered nor kept longer.
   */
  staleMs: number;
  /**
   * What a refresh looks at when its turn comes (#14): whether the dataset still has the option on,
   * whoever runs the queue, and which version is published.
   */
  today: { staleOption: boolean; publishedVersionId: string | null };
  logger: Logger;
  /**
   * Whether what was just calculated can be saved under this key. Only on file connections: what is
   * loaded in the workspace did not change while it was being calculated (the store fingerprint is
   * the same as the one that entered the key). `null`: it can always be done.
   */
  keep: (() => Promise<boolean>) | null;
}

/**
 * Decides whether this run goes through the cache and with what key. `null`: it does not (without a
 * configured cache, or the ruling policy is "without cache"), and it runs as before task 10.
 */
export async function planCache(
  deps: {
    db: Database;
    logger: Logger;
    queryCache?: QueryCacheDeps | undefined;
    refresh?: RefreshQueue | undefined;
  },
  workspaceId: string,
  run: {
    connectionId: string;
    /**
     * What it reads: the published version of a dataset, or every dataset a statement of a model goes
     * through (ADR 0476).
     */
    of: CachedReading;
    /** The fingerprint of the query, with the access decision of whoever asks inside. */
    fingerprint: string;
    limits: QueryLimits;
    /**
     * The fingerprint of the connection secrets (the vault gives it, `sealedSecretsStamp`): another
     * credential, another key. It is asked for only if the policy saves something.
     */
    secretsStamp: () => Promise<string | null>;
    /**
     * Only for a connection that runs over the materialization store (files): what that connection
     * has loaded. Other loaded data, another key. If it gives `null` (there is a load in course in
     * the connection), the cache is not used. `null` in the other connections.
     */
    storeStamp: (() => Promise<string | null>) | null;
    /**
     * Whether the expired can be delivered with this source: one that launches jobs and runs in
     * serverless cannot (see `RefreshQueue.asyncSourcesStore`).
     */
    staleAllowed: boolean;
  },
): Promise<CachePlan | null> {
  const cache = deps.queryCache;
  if (cache === undefined) return null;
  const datasetIds = run.of.kind === "dataset" ? [run.of.id] : run.of.ids;
  // The credential is of the connection, and they all come from it: it is asked for once.
  let secrets: Promise<string | null> | undefined;
  const secretsOnce = () => {
    secrets ??= run.secretsStamp();
    return secrets;
  };
  const contexts: CacheContext[] = [];
  for (const datasetId of datasetIds) {
    const context = await cacheContextOf(
      deps.db,
      cache.installation,
      { workspaceId, datasetId },
      secretsOnce,
    );
    // One that is always asked live is enough for the whole not to be kept.
    if (context === null || context.policy.kind === "none") return null;
    contexts.push(context);
  }
  const [context] = contexts;
  if (context === undefined) return null;
  let epochs: Epochs[];
  try {
    epochs = await Promise.all(
      datasetIds.map((datasetId) =>
        readEpochs(cache.cache, { workspaceId, connectionId: run.connectionId, datasetId }),
      ),
    );
  } catch (error) {
    // Without knowing the generation the key cannot be built: the cache is not used, the query is.
    deps.logger.warn("query.cache.unavailable", { error });
    return null;
  }
  let store: string | null = null;
  let keep: CachePlan["keep"] = null;
  const readStore = run.storeStamp;
  if (readStore !== null) {
    try {
      store = await readStore();
    } catch (error) {
      // Without knowing what is loaded the key cannot be built: the cache is not used, the query
      // is.
      deps.logger.warn("query.cache.unavailable", { error });
      return null;
    }
    // A load in course in the connection: what is calculated may be the old table or the new one,
    // and there is no fingerprint that separates them. It is neither read nor saved until the row
    // changes.
    if (store === null) return null;
    // The fingerprint is read before the data. If between the two reads a table is loaded or
    // removed, what was calculated is not of this fingerprint; and removing a table can build it
    // again (the row disappears). So it is only saved if the fingerprint is still the same on
    // finishing.
    const before = store;
    keep = async () => {
      try {
        return (await readStore()) === before;
      } catch (error) {
        deps.logger.warn("query.cache.unavailable", { error });
        return false;
      }
    };
  }
  const digest = queryCacheDigest({
    workspaceId,
    connectionId: run.connectionId,
    connectionStamp: context.connectionStamp,
    of: run.of,
    fingerprint: run.fingerprint,
    limits: run.limits,
    epochs,
    store,
  });
  return {
    deps: cache,
    key: { workspaceId, digest },
    expiresOf: soonestOf(contexts.map(expiryOf)),
    // Without someone to refresh, or with a source whose refresh would not save, the expired is not
    // delivered.
    staleMs: deps.refresh !== undefined && run.staleAllowed ? context.staleMs : 0,
    today: {
      staleOption: context.staleMs > 0,
      publishedVersionId: context.publishedVersionId,
    },
    logger: deps.logger,
    keep,
  };
}

/** When the first of several expires: what joins them holds while all of them do. */
const soonestOf =
  (expiries: readonly ((storedAt: Date) => Date | null)[]) =>
  (storedAt: Date): Date | null =>
    expiries.reduce<Date | null>((soonest, expiry) => {
      const one = expiry(storedAt);
      if (one === null) return soonest;
      return soonest === null || one < soonest ? one : soonest;
    }, null);

export interface ServedQuery {
  result: QueryResult;
  /**
   * If it came out of the cache: its age and until when it holds. `null` if this request calculated
   * it.
   */
  cached: { ageSeconds: number; expiresAt: Date | null } | null;
  /** What came out of the cache had already expired (`expiresAt` is in the past): ADR 0111. */
  stale: boolean;
}

/** The query time ran out waiting for another that was calculating the same thing. */
function waitTimeout(limits: QueryLimits): AppError {
  return new AppError("source_error", "The query did not finish within the time limit", {
    details: { errorClass: "timeout", limit: "time", max: limits.timeoutMs },
  });
}

/**
 * Delivers the cache result if it is current. If not, this request or the one that won the claim
 * (it may be from another instance) goes to the source with `fromSource`, and the rest wait.
 */
export async function serveFromCache(
  plan: CachePlan,
  fromSource: () => Promise<QueryResult>,
  options: {
    limits: QueryLimits;
    signal: AbortSignal | undefined;
    /**
     * `false`: do not deliver the expired even if the dataset asks for it (prewarming, ADR 0043).
     */
    deliverStale?: boolean;
  },
): Promise<ServedQuery> {
  let computed: QueryResult | undefined;
  const served = await plan.deps.results.serve<StoredQueryResult>({
    ...plan.key,
    expiresOf: plan.expiresOf,
    waitMs: options.limits.timeoutMs,
    signal: options.signal,
    // Delivering the expired belongs to whoever asked for it; saving for whoever does deliver it,
    // to all.
    ...(plan.staleMs > 0 && options.deliverStale !== false ? { staleMs: plan.staleMs } : {}),
    ...(plan.staleMs > 0 ? { keepStaleMs: plan.staleMs } : {}),
    onAbort: () => cancelledError(),
    onTimeout: () => waitTimeout(options.limits),
    compute: async () => {
      computed = await fromSource();
      return toStored(computed);
    },
    ...(plan.keep === null ? {} : { keep: plan.keep }),
  });
  if (computed !== undefined) return { result: computed, cached: null, stale: false };
  const result = fromStored(served.value);
  if (result === null) {
    // What was saved does not have the expected shape (another version of the app wrote it): it is
    // ignored.
    plan.logger.warn("query.cache.unreadable", { digest: plan.key.digest });
    return { result: await fromSource(), cached: null, stale: false };
  }
  const age = Math.floor((plan.deps.now().getTime() - served.storedAt.getTime()) / 1000);
  return {
    result,
    cached: { ageSeconds: Math.max(0, age), expiresAt: served.expiresAt },
    stale: served.origin === "stale",
  };
}

/**
 * The refresh of what expired, already inside the queue (ADR 0111): it recalculates the key of the
 * plan if nobody else does it and there is nothing current, and saves it (with the usual dating
 * rule). It waits for nobody: if another calculates this key, or there is already something
 * current, it does not calculate and says so. Whoever runs it already has its slot in the
 * connection, so waiting for another with a slot taken could jam it.
 */
export async function refreshInCache(
  plan: CachePlan,
  fromSource: () => Promise<QueryResult>,
): Promise<QueryResult> {
  let computed: QueryResult | undefined;
  const outcome = await plan.deps.results.refresh({
    ...plan.key,
    expiresOf: plan.expiresOf,
    ...(plan.staleMs > 0 ? { keepStaleMs: plan.staleMs } : {}),
    compute: async () => {
      computed = await fromSource();
      return toStored(computed);
    },
    ...(plan.keep === null ? {} : { keep: plan.keep }),
  });
  if (outcome.kind !== "computed" || computed === undefined) {
    throw new QueryRefreshSkipped(outcome.kind === "computed" ? "fresh" : outcome.kind);
  }
  return computed;
}

/**
 * What another run left before with this same key, if it is still current. It waits for nobody and
 * does not claim the key: it is what the long query queue uses (ADR 0041, "Integration with tasks
 * 11 and 17"). Current is the same as for `serveFromCache`: today's policy and the life cap of
 * the installation.
 */
export async function peekCache(plan: CachePlan): Promise<
  | (Omit<ServedQuery, "cached"> & {
      cached: NonNullable<ServedQuery["cached"]>;
    })
  | null
> {
  const stored = await plan.deps.results.read<StoredQueryResult>(plan.key);
  if (stored === undefined) return null;
  const now = plan.deps.now().getTime();
  const expires = plan.expiresOf(stored.storedAt);
  if (expires !== null && expires.getTime() <= now) return null;
  if (now - stored.storedAt.getTime() >= plan.deps.maxAgeMs) return null;
  const result = fromStored(stored.value);
  if (result === null) {
    plan.logger.warn("query.cache.unreadable", { digest: plan.key.digest });
    return null;
  }
  const age = Math.floor((now - stored.storedAt.getTime()) / 1000);
  return { result, cached: { ageSeconds: Math.max(0, age), expiresAt: expires }, stale: false };
}

/**
 * Saves a result this run calculated, under the key of the plan. `startedAt` is when it started to
 * calculate it (with the cache clock, `plan.deps.now`): what is saved holds from there. If what is
 * loaded in the workspace changed while it was being calculated (`plan.keep`), it is not saved.
 */
export async function storeInCache(
  plan: CachePlan,
  result: QueryResult,
  startedAt: Date,
): Promise<void> {
  if (plan.keep !== null && !(await plan.keep())) return;
  await plan.deps.results.put(
    {
      ...plan.key,
      expiresOf: plan.expiresOf,
      startedAt,
      ...(plan.staleMs > 0 ? { keepStaleMs: plan.staleMs } : {}),
    },
    toStored(result),
  );
}
