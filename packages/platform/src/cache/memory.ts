/**
 * In-memory cache of the process. It only works with one instance: the configuration prevents using
 * it with more than one or in serverless mode. It has an entry cap so as not to grow endlessly; on
 * reaching the cap, the one unused for longest goes out.
 */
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

export interface MemoryCacheOptions {
  now?: Clock;
  /** Entry cap. By default 10,000. */
  maxEntries?: number;
}

interface Entry {
  text: string;
  expiresAt: number | undefined;
}

export function createMemoryCache(options: MemoryCacheOptions = {}): Cache {
  const now = options.now ?? (() => new Date());
  const maxEntries = options.maxEntries ?? 10_000;
  // A Map remembers the insertion order: reinserting on reading leaves what is used at the end.
  const entries = new Map<string, Entry>();

  const alive = (entry: Entry, at: number) => entry.expiresAt === undefined || entry.expiresAt > at;

  return {
    async get<T extends JsonValue = JsonValue>(key: string): Promise<T | undefined> {
      assertCacheKey(key);
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (!alive(entry, now().getTime())) {
        entries.delete(key);
        return undefined;
      }
      entries.delete(key);
      entries.set(key, entry);
      return JSON.parse(entry.text) as T;
    },

    async set(key: string, value: JsonValue, setOptions?: CacheSetOptions): Promise<void> {
      assertCacheKey(key);
      const ttl = assertTtl(setOptions);
      const text = encodeCacheValue(value);
      entries.delete(key);
      entries.set(key, {
        text,
        expiresAt: ttl === undefined ? undefined : now().getTime() + ttl,
      });
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next();
        if (oldest.done) break;
        entries.delete(oldest.value);
      }
    },

    async setIfAbsent(
      key: string,
      value: JsonValue,
      setOptions?: CacheSetOptions,
    ): Promise<boolean> {
      assertCacheKey(key);
      const ttl = assertTtl(setOptions);
      const text = encodeCacheValue(value);
      const current = entries.get(key);
      if (current && alive(current, now().getTime())) return false;
      // There is nothing between the check and the write: the Node process is not interrupted here.
      entries.delete(key);
      entries.set(key, {
        text,
        expiresAt: ttl === undefined ? undefined : now().getTime() + ttl,
      });
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next();
        if (oldest.done) break;
        entries.delete(oldest.value);
      }
      return true;
    },

    async renewIfOwner(key: string, owner: string, renewOptions: { ttlMs: number }) {
      assertCacheKey(key);
      const ttl = assertRenewTtl(renewOptions);
      const text = encodeCacheOwner(owner);
      const current = entries.get(key);
      const at = now().getTime();
      // Expired counts as absent. With nothing between comparing and writing: Node is not
      // interrupted.
      if (!current || !alive(current, at) || current.text !== text) return false;
      // It is reinserted so that the entry cap does not take out a live claim.
      entries.delete(key);
      entries.set(key, { text: current.text, expiresAt: at + ttl });
      return true;
    },

    async releaseIfOwner(key: string, owner: string): Promise<boolean> {
      assertCacheKey(key);
      const text = encodeCacheOwner(owner);
      const current = entries.get(key);
      if (!current || !alive(current, now().getTime()) || current.text !== text) return false;
      entries.delete(key);
      return true;
    },

    async delete(key: string): Promise<void> {
      assertCacheKey(key);
      entries.delete(key);
    },

    async prune(): Promise<number> {
      const at = now().getTime();
      let removed = 0;
      for (const [key, entry] of entries) {
        if (!alive(entry, at)) {
          entries.delete(key);
          removed += 1;
        }
      }
      return removed;
    },
  };
}
