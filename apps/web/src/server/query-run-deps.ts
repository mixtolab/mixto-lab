/**
 * What the query engine needs in the app: that of the connections, plus the installation limits and
 * the key of the value fingerprint.
 */
import type { AppConfig, Logger } from "@mixto/core";
import { createResultCache, MATERIALIZATION_MAX_LOAD_MS } from "@mixto/platform";
import type { QueryLimits } from "@mixto/query";
import type { CacheInvalidationDeps } from "./cache-invalidation";
import type { CacheSettingsDeps } from "./cache-settings";
import { getConfig } from "./config";
import { getConnectionDeps, getConnectorRegistry } from "./connectors";
import { getDb } from "./db";
import { getCache, getFileStore } from "./platform";
import type { QueryCacheDeps } from "./query-cache";
import { installationPolicyOf } from "./query-cache";
import { kickQueryJobs, type QueryJobDeps, submitRefreshJob } from "./query-jobs";
import { fingerprintKey, type QueryRunDeps } from "./query-run";
import type { SlotPolicy } from "./query-slots";
import type { SavedDatasetDeps } from "./saved-datasets";

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** The ceiling of each query, as the configuration says it. */
export function installLimits(config: AppConfig): QueryLimits {
  return {
    maxRows: config.QUERY_MAX_ROWS,
    timeoutMs: config.QUERY_TIMEOUT_SECONDS * 1000,
    maxResultBytes: config.QUERY_MAX_RESULT_MB * MB,
    maxBytesRead: config.QUERY_MAX_READ_GB * GB,
  };
}

/** The installation result cache (ADR 0041), with what its configuration says. */
export function installQueryCache(config: AppConfig, logger: Logger): QueryCacheDeps {
  const cache = getCache();
  const maxAgeMs = config.QUERY_CACHE_MAX_AGE_HOURS * 3_600_000;
  return {
    results: createResultCache({
      cache,
      files: getFileStore(),
      inlineMaxBytes: config.QUERY_CACHE_INLINE_MAX_KB * 1024,
      maxAgeMs,
      onError: (event, error) => logger.warn(event, { error }),
    }),
    cache,
    installation: installationPolicyOf(config.QUERY_CACHE_DEFAULT_SECONDS),
    maxAgeMs,
    now: () => new Date(),
  };
}

/** How many queries run at once per connection and how long the short queue waits. */
export function installConcurrency(config: AppConfig): SlotPolicy {
  return {
    maxConcurrent: config.QUERY_MAX_CONCURRENT,
    maxWaiting: config.QUERY_QUEUE_MAX,
    maxWaitMs: config.QUERY_QUEUE_WAIT_SECONDS * 1000,
    // Per person: no more than N running across all connections, no more than Q waiting on one.
    maxPerPerson: config.QUERY_MAX_PER_PERSON,
    maxWaitingPerPerson: config.QUERY_QUEUE_PER_PERSON,
  };
}

export function getQueryRunDeps(requestId?: string): QueryRunDeps {
  const config = getConfig();
  const { db, box, registry, network, logger, store } = getConnectionDeps(requestId);
  return {
    queryCache: installQueryCache(config, logger),
    db,
    box,
    registry,
    network,
    logger,
    ...(store === undefined ? {} : { store }),
    limits: installLimits(config),
    agentOutput: config.AGENT_DATA_OUTPUT_DEFAULT,
    concurrency: installConcurrency(config),
    // In server mode, releasing a slot wakes the long query runner (ADR 0118).
    ...(config.RUN_MODE === "server"
      ? { afterSlotRelease: () => kickQueryJobs(getQueryJobDeps(requestId)) }
      : {}),
    fingerprintKey: fingerprintKey(config.AUTH_SECRET),
    // The expired is delivered only if someone refreshes it (task 31, ADR 0111): the long query
    // queue, which serves in serverless. With a source that launches jobs, the refresh only saves
    // in server mode (ADR 0041).
    refresh: {
      submit: (input) => submitRefreshJob(getQueryJobDeps(requestId), input),
      asyncSourcesStore: config.RUN_MODE === "server",
    },
  };
}

/** What saving a dataset in the store and refreshing it needs (ADR 0269). */
export function getSavedDatasetDeps(requestId?: string): SavedDatasetDeps {
  const config = getConfig();
  const { store, ...deps } = getQueryRunDeps(requestId);
  if (store === undefined) throw new Error("The materialization store is missing");
  return {
    ...deps,
    store,
    ceilings: {
      maxRows: config.SAVED_DATASET_MAX_ROWS,
      maxBytes: config.SAVED_DATASET_MAX_MB * MB,
      workspaceBytes: config.SAVED_DATASETS_WORKSPACE_MAX_MB * MB,
    },
    refreshTimeoutMs: Math.min(
      config.QUERY_JOB_TIMEOUT_SECONDS * 1000,
      MATERIALIZATION_MAX_LOAD_MS,
    ),
  };
}

/**
 * What invalidating the cache by hand needs (ADR 0043): the database and the installation cache.
 */
export function getCacheInvalidationDeps(): CacheInvalidationDeps {
  return {
    db: getDb(),
    queryCache: {
      cache: getCache(),
      maxAgeMs: getConfig().QUERY_CACHE_MAX_AGE_HOURS * 3_600_000,
    },
  };
}

/** What choosing and reading the cache policy needs (ADR 0041). */
export function getCacheSettingsDeps(): CacheSettingsDeps {
  return {
    db: getDb(),
    installation: installationPolicyOf(getConfig().QUERY_CACHE_DEFAULT_SECONDS),
    staleRefresh: {
      registry: getConnectorRegistry(),
      asyncSourcesStore: getConfig().RUN_MODE === "server",
    },
  };
}

/**
 * What belongs to long queries: where the result ends up, how long everything lasts and whether the
 * process stays.
 */
export function getQueryJobDeps(requestId?: string): QueryJobDeps {
  const config = getConfig();
  return {
    ...getQueryRunDeps(requestId),
    files: getFileStore(),
    jobTimeoutMs: config.QUERY_JOB_TIMEOUT_SECONDS * 1000,
    maxJobsPerPerson: config.QUERY_JOBS_PER_PERSON,
    resultTtlMs: config.QUERY_JOB_RESULT_HOURS * 60 * 60 * 1000,
    // In server mode the process stays alive after responding; in serverless it does not.
    resident: config.RUN_MODE === "server",
  };
}
