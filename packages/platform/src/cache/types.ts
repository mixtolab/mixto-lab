/**
 * Contract of the shared cache. Every implementation (memory, Postgres and those that come later)
 * meets the same and proves it by passing the conformance suite of `@mixto/platform/testing`.
 *
 * - It stores JSON values. What is read is a copy: changing it does not change what is stored.
 * - A value is stored as `JSON.stringify` would leave it and is read with `JSON.parse`, the same in
 *   all implementations (a date comes back as text).
 * - The expiry is optional and goes in milliseconds. An expired entry is not returned.
 * - The key is text of 1 to 512 characters, without control characters. Whoever stores something of
 *   a workspace puts the workspace in the key.
 * - A claim (`setIfAbsent`) has an owner: the value stored by whoever took it. Renewing it and
 *   releasing it go with `renewIfOwner` and `releaseIfOwner`, which look at the value and act in a
 *   single atomic operation. What can be required of each adapter is in ADR 0075.
 */
import { AppError } from "@mixto/core";

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export interface CacheSetOptions {
  /** How long the entry lives, in milliseconds. Without this it does not expire. */
  ttlMs?: number;
}

export interface Cache {
  /** The stored value, or `undefined` if it does not exist or expired. */
  get<T extends JsonValue = JsonValue>(key: string): Promise<T | undefined>;
  /** Stores or replaces the value of the key. */
  set(key: string, value: JsonValue, options?: CacheSetOptions): Promise<void>;
  /**
   * Stores the value only if the key does not exist (or has already expired), and says whether it
   * stored it. It is atomic even if several instances call it at once: only one receives `true`. It
   * serves to claim a job (for example, "I compute this result") without a separate table.
   */
  setIfAbsent(key: string, value: JsonValue, options?: CacheSetOptions): Promise<boolean>;
  /**
   * Renews a claim: if the key exists, is current and its value is `owner`, it gives it `ttlMs`
   * more from now, without changing its value, and returns `true`. In any other case (it does not
   * exist, it expired, or another owner has it) it touches nothing and returns `false`: whoever
   * receives it knows they are no longer the owner. Comparing and writing is a single atomic
   * operation, never reading and then writing. `owner` is a text that is not repeated between
   * processes or between claims; it is compared with the value as `setIfAbsent` left it (ADR 0075).
   */
  renewIfOwner(key: string, owner: string, options: { ttlMs: number }): Promise<boolean>;
  /**
   * Releases a claim: deletes the key only if it is current and its value is `owner`, and says
   * whether it deleted it. If it expired, does not exist or belongs to another owner it touches
   * nothing and returns `false`. Atomic, like `renewIfOwner`.
   */
  releaseIfOwner(key: string, owner: string): Promise<boolean>;
  /** Deletes the key. Deleting one that does not exist is not an error. */
  delete(key: string): Promise<void>;
  /** Deletes the expired entries and says how many. The cleanup task calls it. */
  prune(): Promise<number>;
}

/** Clock of the cache. Tests pass their own to move time. */
export type Clock = () => Date;

export const MAX_CACHE_KEY_LENGTH = 512;
// Control characters are no good in a key and some services reject them.
function hasControl(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function assertCacheKey(key: string): void {
  if (key.length === 0 || key.length > MAX_CACHE_KEY_LENGTH || hasControl(key)) {
    throw new AppError(
      "validation_failed",
      `Cache key must have 1 to ${MAX_CACHE_KEY_LENGTH} characters and no control characters`,
      { details: { reason: "invalid_cache_key" } },
    );
  }
}

export function assertTtl(options: CacheSetOptions | undefined): number | undefined {
  const ttl = options?.ttlMs;
  if (ttl === undefined) return undefined;
  if (!Number.isInteger(ttl) || ttl <= 0) {
    throw new AppError("validation_failed", "Cache ttlMs must be a positive whole number", {
      details: { reason: "invalid_cache_ttl" },
    });
  }
  return ttl;
}

/** The term of a renewal: required, an integer and positive. */
export function assertRenewTtl(options: { ttlMs: number }): number {
  const ttl = assertTtl(options);
  if (ttl === undefined) {
    throw new AppError("validation_failed", "Cache ttlMs is required to renew", {
      details: { reason: "invalid_cache_ttl" },
    });
  }
  return ttl;
}

/**
 * The owner of a claim has to be a text: it is compared by its JSON, without the ambiguity of the
 * order of an object's keys, and in a service with scripts (Redis) it is a text comparison. Returns
 * the text it is stored and compared with.
 */
export function encodeCacheOwner(owner: string): string {
  if (typeof owner !== "string") {
    throw new AppError("validation_failed", "Cache owner must be a string", {
      details: { reason: "invalid_cache_owner" },
    });
  }
  return encodeCacheValue(owner);
}

/** Turns the value into JSON text. It rejects what JSON cannot store as is. */
export function encodeCacheValue(value: JsonValue): string {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch (cause) {
    throw new AppError("validation_failed", "Cache value is not valid JSON", {
      details: { reason: "invalid_cache_value" },
      cause,
    });
  }
  // `JSON.stringify(undefined)` does not throw: it returns undefined.
  if (text === undefined) {
    throw new AppError("validation_failed", "Cache value is not valid JSON", {
      details: { reason: "invalid_cache_value" },
    });
  }
  return text;
}
