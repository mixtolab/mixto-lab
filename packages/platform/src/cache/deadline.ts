/**
 * Deadline per operation for the cache (ADR 0083, "Changes from the review").
 *
 * The `Cache` contract has no way to cancel an operation, and an adapter may end up without
 * answering (the network was cut without notice, the row is held by someone else). Whoever waits
 * for that answer without a deadline waits forever. Here the deadline is put on the side of whoever
 * waits, with a clock of this process: it does not depend on the operation or anyone else
 * answering.
 *
 * The operation is not cancelled: it stops being awaited. It may reach the cache later, and whoever
 * launched it no longer finds out. Nor does it release what the adapter has taken (a connection,
 * for example): the adapter has to cut that with its own deadline.
 */
import { AppError } from "@mixto/core";
import type { Cache, CacheSetOptions, JsonValue } from "./types";

/** The most waited, by default, for an operation of the installation's cache. */
export const CACHE_OPERATION_MS = 10_000;

/**
 * Waits for `work`, but no longer than `limitMs`. Past the deadline it fails with an `internal`
 * error, the same as if the storage had given an error. If `work` answers earlier, it delivers its
 * result.
 */
export function withDeadline<T>(work: Promise<T>, limitMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new AppError("internal", "The storage did not answer in time", {
          details: { reason: "storage_operation_timeout", limitMs },
        }),
      );
    }, limitMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * The same cache, with a deadline on each operation on a key. `prune` carries no deadline: it
 * deletes everything expired in one go and takes as long as there is to delete; cleanup calls it,
 * not a request.
 *
 * It is for whoever uses the cache directly from a request (reading or changing an entry). **It is
 * not passed to `createResultCache`**, which sets its own deadlines and needs to see the real
 * answer of each operation: with it, it counts the renewals that are still unanswered (its cap) and
 * releases the claim that arrived late. Behind this deadline a hung operation would look finished
 * while it still takes up its connection.
 */
export function createDeadlineCache(cache: Cache, operationMs: number = CACHE_OPERATION_MS): Cache {
  return {
    get<T extends JsonValue = JsonValue>(key: string): Promise<T | undefined> {
      return withDeadline(cache.get<T>(key), operationMs);
    },
    set(key: string, value: JsonValue, options?: CacheSetOptions): Promise<void> {
      return withDeadline(cache.set(key, value, options), operationMs);
    },
    setIfAbsent(key: string, value: JsonValue, options?: CacheSetOptions): Promise<boolean> {
      return withDeadline(cache.setIfAbsent(key, value, options), operationMs);
    },
    renewIfOwner(key: string, owner: string, options: { ttlMs: number }): Promise<boolean> {
      return withDeadline(cache.renewIfOwner(key, owner, options), operationMs);
    },
    releaseIfOwner(key: string, owner: string): Promise<boolean> {
      return withDeadline(cache.releaseIfOwner(key, owner), operationMs);
    },
    delete(key: string): Promise<void> {
      return withDeadline(cache.delete(key), operationMs);
    },
    prune(): Promise<number> {
      return cache.prune();
    },
  };
}
