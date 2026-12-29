/**
 * Cache in the configuration database (`cache_entry` table). It works with any number of instances
 * and in serverless mode, because it stores nothing in the process.
 *
 * The time comes from the database, so that all instances see an entry expire at the same time even
 * if their clocks differ. Tests pass their own clock.
 */
import { cacheEntry, type DatabaseExecutor } from "@mixto/db";
import { and, eq, gt, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import {
  assertCacheKey,
  assertRenewTtl,
  assertTtl,
  type Cache,
  type CacheSetOptions,
  type Clock,
  encodeCacheOwner,
  encodeCacheValue,
  type JsonValue,
} from "./types";

export interface PostgresCacheOptions {
  /** Own clock; without it the database time is used. */
  now?: Clock;
}

export function createPostgresCache(
  db: DatabaseExecutor,
  options: PostgresCacheOptions = {},
): Cache {
  const at = (): SQL =>
    options.now ? sql`${options.now().toISOString()}::timestamptz` : sql`now()`;

  // Current: it never expires, or expires after now. An expired row counts as absent.
  const alive = (): SQL | undefined =>
    or(isNull(cacheEntry.expiresAt), gt(cacheEntry.expiresAt, at()));

  return {
    async get<T extends JsonValue = JsonValue>(key: string): Promise<T | undefined> {
      assertCacheKey(key);
      const rows = await db
        .select({ value: cacheEntry.value })
        .from(cacheEntry)
        .where(and(eq(cacheEntry.key, key), alive()))
        .limit(1);
      const row = rows[0];
      return row === undefined ? undefined : (JSON.parse(row.value) as T);
    },

    async set(key: string, value: JsonValue, setOptions?: CacheSetOptions): Promise<void> {
      assertCacheKey(key);
      const ttl = assertTtl(setOptions);
      const text = encodeCacheValue(value);
      const expiresAt =
        ttl === undefined ? sql`null` : sql`${at()} + make_interval(secs => ${ttl / 1000})`;
      await db
        .insert(cacheEntry)
        .values({ key, value: text, expiresAt, updatedAt: at() })
        .onConflictDoUpdate({
          target: cacheEntry.key,
          set: { value: text, expiresAt, updatedAt: at() },
        });
    },

    async setIfAbsent(
      key: string,
      value: JsonValue,
      setOptions?: CacheSetOptions,
    ): Promise<boolean> {
      assertCacheKey(key);
      const ttl = assertTtl(setOptions);
      const text = encodeCacheValue(value);
      const expiresAt =
        ttl === undefined ? sql`null` : sql`${at()} + make_interval(secs => ${ttl / 1000})`;
      // A single statement: it inserts, or overwrites the entry only if it already expired. With
      // another call at the same time on the same key, the database makes the second wait until the
      // first ends and looks at the condition again, so only one receives a row back.
      const rows = await db
        .insert(cacheEntry)
        .values({ key, value: text, expiresAt, updatedAt: at() })
        .onConflictDoUpdate({
          target: cacheEntry.key,
          set: { value: text, expiresAt, updatedAt: at() },
          setWhere: sql`${cacheEntry.expiresAt} is not null and ${cacheEntry.expiresAt} <= ${at()}`,
        })
        .returning({ key: cacheEntry.key });
      return rows.length > 0;
    },

    async renewIfOwner(
      key: string,
      owner: string,
      renewOptions: { ttlMs: number },
    ): Promise<boolean> {
      assertCacheKey(key);
      const ttl = assertRenewTtl(renewOptions);
      const text = encodeCacheOwner(owner);
      // A single statement: it compares the owner and the expiry and writes on the same row. If
      // another call changes the row at the same time, the database makes this one wait until the
      // other ends and evaluates the condition again on the already changed row: it never renews
      // someone else's claim.
      const rows = await db
        .update(cacheEntry)
        .set({ expiresAt: sql`${at()} + make_interval(secs => ${ttl / 1000})`, updatedAt: at() })
        .where(and(eq(cacheEntry.key, key), eq(cacheEntry.value, text), alive()))
        .returning({ key: cacheEntry.key });
      return rows.length > 0;
    },

    async releaseIfOwner(key: string, owner: string): Promise<boolean> {
      assertCacheKey(key);
      const text = encodeCacheOwner(owner);
      const rows = await db
        .delete(cacheEntry)
        .where(and(eq(cacheEntry.key, key), eq(cacheEntry.value, text), alive()))
        .returning({ key: cacheEntry.key });
      return rows.length > 0;
    },

    async delete(key: string): Promise<void> {
      assertCacheKey(key);
      await db.delete(cacheEntry).where(eq(cacheEntry.key, key));
    },

    async prune(): Promise<number> {
      const removed = await db
        .delete(cacheEntry)
        .where(lte(cacheEntry.expiresAt, at()))
        .returning({ key: cacheEntry.key });
      return removed.length;
    },
  };
}
