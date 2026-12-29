/**
 * Cache policy of the results (F1 task 10, ADR 0041). How old a stored result can be and still be
 * handed over instead of asking the source again.
 *
 * Four policies:
 * - `none`: no cache. The source is always queried.
 * - `duration`: valid for N seconds from when it was stored.
 * - `daily_at`: valid until the next time the workspace clock reads that time (`HH:MM`), in the
 *   workspace's time zone. It serves sources that are loaded once a day.
 * - `manual`: valid until someone invalidates it (with a lifetime cap of the installation).
 *
 * It is chosen per dataset, with a default per connection and another per installation. This file
 * only defines the shape and the rules for choosing; computing when it expires goes in
 * `@mixto/query` because it needs the time zone. It is stored in plain columns (`cache_policy`,
 * `cache_seconds`, `cache_daily_at`), not as a document.
 */
import { AppError } from "./errors";

export const CACHE_POLICY_KINDS = ["none", "duration", "daily_at", "manual"] as const;
export type CachePolicyKind = (typeof CACHE_POLICY_KINDS)[number];

export type CachePolicy =
  | { readonly kind: "none" }
  | { readonly kind: "duration"; readonly seconds: number }
  | { readonly kind: "daily_at"; readonly time: string }
  | { readonly kind: "manual" };

/** A duration goes from one second to one year. More than that is `manual`. */
export const CACHE_DURATION_MIN_SECONDS = 1;
export const CACHE_DURATION_MAX_SECONDS = 365 * 24 * 60 * 60;

/** The time of day: `HH:MM`, from 00:00 to 23:59. */
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isCacheTime(value: unknown): value is string {
  return typeof value === "string" && TIME.test(value);
}

/** Minutes since midnight of an `HH:MM` time. */
export function cacheTimeMinutes(time: string): number {
  const match = TIME.exec(time);
  if (!match) {
    throw new AppError("validation_failed", "The time of day must be HH:MM", {
      details: { reason: "invalid_cache_policy", field: "time" },
    });
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * The policy that says to store nothing. It is that of an installation that did not configure
 * another.
 */
export const NO_CACHE: CachePolicy = { kind: "none" };

/** What a database row says: the three columns, all empty or with what its type asks for. */
export interface CachePolicyColumns {
  readonly cachePolicy: string | null;
  readonly cacheSeconds: number | null;
  readonly cacheDailyAt: string | null;
}

function invalid(field: string, message: string): AppError {
  return new AppError("validation_failed", message, {
    details: { reason: "invalid_cache_policy", field },
  });
}

/**
 * Checks a policy that comes from outside (the API) and leaves it in its shape. It rejects a type
 * that does not exist, a duration out of range, a badly written time and any data left over.
 */
export function parseCachePolicy(raw: unknown): CachePolicy {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw invalid("policy", "The cache policy must be an object");
  }
  const input = raw as Record<string, unknown>;
  const kind = input.kind;
  const allowed = (...keys: string[]) => {
    for (const key of Object.keys(input)) {
      if (key !== "kind" && !keys.includes(key)) {
        throw invalid(key, "The cache policy has a field that does not belong to its kind");
      }
    }
  };
  switch (kind) {
    case "none":
    case "manual":
      allowed();
      return { kind };
    case "duration": {
      allowed("seconds");
      const seconds = input.seconds;
      if (
        typeof seconds !== "number" ||
        !Number.isInteger(seconds) ||
        seconds < CACHE_DURATION_MIN_SECONDS ||
        seconds > CACHE_DURATION_MAX_SECONDS
      ) {
        throw invalid("seconds", "The duration must be a whole number of seconds from 1 to a year");
      }
      return { kind, seconds };
    }
    case "daily_at": {
      allowed("time");
      if (!isCacheTime(input.time)) throw invalid("time", "The time of day must be HH:MM");
      return { kind, time: input.time };
    }
    default:
      throw invalid("kind", "The cache policy kind is not known");
  }
}

/** The columns that store a policy. `null`: no policy of its own, it inherits. */
export function cachePolicyToColumns(policy: CachePolicy | null): CachePolicyColumns {
  if (policy === null) return { cachePolicy: null, cacheSeconds: null, cacheDailyAt: null };
  return {
    cachePolicy: policy.kind,
    cacheSeconds: policy.kind === "duration" ? policy.seconds : null,
    cacheDailyAt: policy.kind === "daily_at" ? policy.time : null,
  };
}

/**
 * The policy that the columns store, or `null` if it has none of its own. The database already
 * requires the three to go together; here a value that does not fit is treated as "no policy of its
 * own" and not as half a policy.
 */
export function cachePolicyFromColumns(columns: CachePolicyColumns): CachePolicy | null {
  try {
    switch (columns.cachePolicy) {
      case "none":
      case "manual":
        return { kind: columns.cachePolicy };
      case "duration":
        return parseCachePolicy({ kind: "duration", seconds: columns.cacheSeconds });
      case "daily_at":
        return parseCachePolicy({ kind: "daily_at", time: columns.cacheDailyAt });
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** Where the policy in force comes from. */
export type CachePolicySource = "dataset" | "connection" | "installation";

/**
 * The policy in force: the dataset's; if it has none, its connection's; if not that either, the
 * installation's (which unconfigured is "no cache": everything as before the cache).
 */
export function resolveCachePolicy(layers: {
  dataset: CachePolicy | null;
  connection: CachePolicy | null;
  installation: CachePolicy;
}): { policy: CachePolicy; source: CachePolicySource } {
  if (layers.dataset !== null) return { policy: layers.dataset, source: "dataset" };
  if (layers.connection !== null) return { policy: layers.connection, source: "connection" };
  return { policy: layers.installation, source: "installation" };
}

/** The installation's default policy, from the seconds in its configuration. */
export function installationCachePolicy(defaultSeconds: number): CachePolicy {
  return defaultSeconds > 0 ? { kind: "duration", seconds: defaultSeconds } : NO_CACHE;
}
