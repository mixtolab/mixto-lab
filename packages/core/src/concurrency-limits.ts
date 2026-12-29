/**
 * The per-person caps and those of the materialization store (F1 task 24, ADR 0114), as the app uses
 * them. The variables are declared and validated in `config.ts`, with the others: an odd value (0,
 * negative, a letter) stops the startup with the variable and the reason, it is never silently
 * changed for another. Here the values that depend on another variable are derived.
 *
 * A per-person or per-workspace cap higher than the total is not an error: the lower one wins,
 * because a connection can lower its own cap.
 */
import type { AppConfig } from "./config";

export interface ConcurrencyLimits {
  maxPerPerson: number;
  queuePerPerson: number;
  jobsPerPerson: number;
  /** Read connections to the store per instance. */
  materializationPoolMax: number;
  /** Read connections to the store that one workspace can have. */
  materializationPoolMaxPerSpace: number;
}

/** The per-workspace cap when none was asked for: half of the total rounded up, minimum one. */
export function defaultPoolMaxPerSpace(poolMax: number): number {
  return Math.max(1, Math.ceil(poolMax / 2));
}

/**
 * The caps of an already validated configuration. The store's, without a value, is that of the
 * database pool (`DATABASE_POOL_MAX`); a workspace's, without a value, half of the previous one.
 */
export function concurrencyLimitsOf(
  config: Pick<
    AppConfig,
    | "DATABASE_POOL_MAX"
    | "QUERY_MAX_PER_PERSON"
    | "QUERY_QUEUE_PER_PERSON"
    | "QUERY_JOBS_PER_PERSON"
    | "MATERIALIZATION_POOL_MAX"
    | "MATERIALIZATION_POOL_MAX_PER_SPACE"
  >,
): ConcurrencyLimits {
  const poolMax = config.MATERIALIZATION_POOL_MAX ?? config.DATABASE_POOL_MAX;
  return {
    maxPerPerson: config.QUERY_MAX_PER_PERSON,
    queuePerPerson: config.QUERY_QUEUE_PER_PERSON,
    jobsPerPerson: config.QUERY_JOBS_PER_PERSON,
    materializationPoolMax: poolMax,
    // A per-workspace cap higher than the total is not an error: the lower one wins.
    materializationPoolMaxPerSpace: Math.min(
      poolMax,
      config.MATERIALIZATION_POOL_MAX_PER_SPACE ?? defaultPoolMaxPerSpace(poolMax),
    ),
  };
}
