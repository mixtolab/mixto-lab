/**
 * Lo que necesita el motor de consultas en la app: lo de las conexiones, más los límites de la
 * instalación y la llave de la huella de los valores.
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

/** El techo de cada consulta, como lo dice la configuración. */
export function installLimits(config: AppConfig): QueryLimits {
  return {
    maxRows: config.QUERY_MAX_ROWS,
    timeoutMs: config.QUERY_TIMEOUT_SECONDS * 1000,
    maxResultBytes: config.QUERY_MAX_RESULT_MB * MB,
    maxBytesRead: config.QUERY_MAX_READ_GB * GB,
  };
}

/** La caché de resultados de la instalación (ADR 0041), con lo que dice su configuración. */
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

/** Cuántas consultas corren a la vez por conexión y cuánto espera la cola corta. */
export function installConcurrency(config: AppConfig): SlotPolicy {
  return {
    maxConcurrent: config.QUERY_MAX_CONCURRENT,
    maxWaiting: config.QUERY_QUEUE_MAX,
    maxWaitMs: config.QUERY_QUEUE_WAIT_SECONDS * 1000,
    // Por persona: ni más de N corriendo en todas las conexiones, ni más de Q esperando en una.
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
    // En modo servidor, soltar un lugar despierta a la corredora de consultas largas (ADR 0118).
    ...(config.RUN_MODE === "server"
      ? { afterSlotRelease: () => kickQueryJobs(getQueryJobDeps(requestId)) }
      : {}),
    fingerprintKey: fingerprintKey(config.AUTH_SECRET),
    // Lo vencido se entrega solo si alguien lo refresca (tarea 31, ADR 0111): la cola de consultas
    // largas, que sirve en serverless. Con una fuente que lanza trabajos, el refresco solo guarda
    // en modo servidor (ADR 0041).
    refresh: {
      submit: (input) => submitRefreshJob(getQueryJobDeps(requestId), input),
      asyncSourcesStore: config.RUN_MODE === "server",
    },
  };
}

/** Lo que necesita guardar un dataset en el almacén y refrescarlo (ADR 0269). */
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

/** Lo que necesita invalidar la caché a mano (ADR 0043): la base y la caché de la instalación. */
export function getCacheInvalidationDeps(): CacheInvalidationDeps {
  return {
    db: getDb(),
    queryCache: {
      cache: getCache(),
      maxAgeMs: getConfig().QUERY_CACHE_MAX_AGE_HOURS * 3_600_000,
    },
  };
}

/** Lo que necesita elegir y leer la política de caché (ADR 0041). */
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

/** Lo de las consultas largas: dónde queda el resultado, cuánto dura todo y si el proceso se queda. */
export function getQueryJobDeps(requestId?: string): QueryJobDeps {
  const config = getConfig();
  return {
    ...getQueryRunDeps(requestId),
    files: getFileStore(),
    jobTimeoutMs: config.QUERY_JOB_TIMEOUT_SECONDS * 1000,
    maxJobsPerPerson: config.QUERY_JOBS_PER_PERSON,
    resultTtlMs: config.QUERY_JOB_RESULT_HOURS * 60 * 60 * 1000,
    // En modo servidor el proceso sigue vivo después de responder; en serverless no.
    resident: config.RUN_MODE === "server",
  };
}
