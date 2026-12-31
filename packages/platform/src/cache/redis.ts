/**
 * Cache in Redis (F1 task 29, ADR 0097). It meets the same contract as the Postgres one and passes
 * the same conformance suite. It works with any number of instances and in serverless mode, because
 * it stores nothing in the process.
 *
 * - **Each operation is a Lua script**, which Redis runs without interruption: comparing the owner
 *   of a claim and whether it is current, and writing or deleting, is a single step of the service
 *   (ADR 0075). Nothing reads and then writes from here.
 * - **The clock is Redis's** (`TIME`, inside the same script). The app instances, with different
 *   clocks, see an entry expire at the same instant. Tests pass their own clock (`now`), the same
 *   as with Postgres: the script receives it and does not read `TIME`.
 * - **The expiry is stored next to the value** (field `e`, in milliseconds) and is compared in the
 *   script. Besides, the key carries `PEXPIREAT` at that same instant, so that Redis deletes on its
 *   own what expired; with the Redis clock the two things match. An own clock is for tests only and
 *   has to run ahead of the real one (otherwise, Redis would delete the key on writing it).
 * - **Deadlines in the client** (ADR 0083 and 0088): connecting, each command and the connection's
 *   keepalives. A Redis that does not answer cuts the operation and closes its connection; nothing
 *   stays queued without a connection or is resent on coming back (an operation given up as failed
 *   is not applied later that way).
 * - **A Redis that did not answer is remembered** (`downMemoryMs`, ADR 0346). One request asks for
 *   several things in a row, and without this each one waited its whole deadline again.
 *
 * What no client can avoid: the bytes that already went out to a Redis that was not answering may
 * run when it wakes up. For a claim (`setIfAbsent`) that is a claim that no one computes, and it
 * expires on its own in its term; never a lost or changed piece of data (ADR 0097).
 */
import { AppError, readRedisUrl } from "@mixto/core";
import { Redis } from "ioredis";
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

/**
 * How long the installation's cache remembers that Redis did not answer (ADR 0346): long enough for
 * the operations of one request not to wait one after another, short enough to notice soon that it
 * is back.
 */
export const REDIS_DOWN_MEMORY_MS = 5_000;

/** Before each key. It separates what belongs to the cache from any other use that Redis has. */
export const REDIS_CACHE_KEY_PREFIX = "mixto:cache:";

export interface RedisCacheOptions {
  /**
   * `redis://[user:password@]server[:port][/database]`, or `rediss://`. It is never written in an error.
   */
  url: string;
  /** How long to wait for the connection to be ready, in milliseconds. */
  connectTimeoutMs: number;
  /**
   * How long to wait for the answer of each command, in milliseconds. When it runs out, the connection is
   * closed.
   */
  commandTimeoutMs: number;
  /** How long without traffic before the first keepalive of the connection, in milliseconds. */
  keepAliveMs: number;
  /**
   * For how long, after an operation that Redis did not answer (no connection, no reply), the next
   * ones fail at once without being sent. When that time is over, a single operation tries again,
   * and the others go on failing at once until it knows. An answer, also an error one, forgets it.
   * Without this, or at zero, nothing is remembered.
   */
  downMemoryMs?: number;
  /** The clock `downMemoryMs` is counted with, in milliseconds, never going back. Only for tests. */
  elapsed?: () => number;
  /** Key prefix; by default `REDIS_CACHE_KEY_PREFIX`. */
  keyPrefix?: string;
  /** Own clock. Only for tests: without it, the clock is Redis's. */
  now?: Clock;
}

export interface RedisCache extends Cache {
  /** Closes the connection. The cache is not used afterwards. */
  close(): Promise<void>;
}

// What is common to the scripts. `now` arrives as text in milliseconds, or empty to read `TIME`.
// The numbers that become text again go through `%.0f`: Lua's usual format would put them with an
// exponent and Redis would not accept it.
const PRELUDE = `
local function now_ms(arg)
  if arg ~= '' then return tonumber(arg) end
  local t = redis.call('TIME')
  return tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
end
local function alive(key, now)
  local f = redis.call('HMGET', key, 'v', 'e')
  if f[1] == false then return false end
  if f[2] ~= false and tonumber(f[2]) <= now then return false end
  return true
end
local function expiry(now, ttl)
  if ttl == '' then return '' end
  return string.format('%.0f', now + tonumber(ttl))
end
local function put(key, json, expires)
  redis.call('DEL', key)
  if expires == '' then
    redis.call('HSET', key, 'v', json)
  else
    redis.call('HSET', key, 'v', json, 'e', expires)
    redis.call('PEXPIREAT', key, expires)
  end
end
`;

// All of them receive the key in KEYS[1] and "now" in ARGV[1].
const SCRIPTS = {
  get: `
local now = now_ms(ARGV[1])
if alive(KEYS[1], now) then return redis.call('HGET', KEYS[1], 'v') end
return false`,
  // ARGV[2] value, ARGV[3] term in ms or empty.
  set: `
local now = now_ms(ARGV[1])
put(KEYS[1], ARGV[2], expiry(now, ARGV[3]))
return 1`,
  setIfAbsent: `
local now = now_ms(ARGV[1])
if alive(KEYS[1], now) then return 0 end
put(KEYS[1], ARGV[2], expiry(now, ARGV[3]))
return 1`,
  // ARGV[2] owner (its JSON), ARGV[3] term in ms.
  renewIfOwner: `
local now = now_ms(ARGV[1])
if not alive(KEYS[1], now) then return 0 end
if redis.call('HGET', KEYS[1], 'v') ~= ARGV[2] then return 0 end
local expires = expiry(now, ARGV[3])
redis.call('HSET', KEYS[1], 'e', expires)
redis.call('PEXPIREAT', KEYS[1], expires)
return 1`,
  releaseIfOwner: `
local now = now_ms(ARGV[1])
if not alive(KEYS[1], now) then return 0 end
if redis.call('HGET', KEYS[1], 'v') ~= ARGV[2] then return 0 end
redis.call('DEL', KEYS[1])
return 1`,
  // Deletes the key only if it expired (and is still there).
  pruneOne: `
local now = now_ms(ARGV[1])
if redis.call('EXISTS', KEYS[1]) == 1 and not alive(KEYS[1], now) then
  redis.call('DEL', KEYS[1])
  return 1
end
return 0`,
} as const;

const COMMAND_NAMES = {
  get: "mixtoCacheGet",
  set: "mixtoCacheSet",
  setIfAbsent: "mixtoCacheSetIfAbsent",
  renewIfOwner: "mixtoCacheRenewIfOwner",
  releaseIfOwner: "mixtoCacheReleaseIfOwner",
  pruneOne: "mixtoCachePruneOne",
} as const;

interface CacheCommands {
  mixtoCacheGet(key: string, now: string): Promise<string | null>;
  mixtoCacheSet(key: string, now: string, json: string, ttl: string): Promise<number>;
  mixtoCacheSetIfAbsent(key: string, now: string, json: string, ttl: string): Promise<number>;
  mixtoCacheRenewIfOwner(key: string, now: string, owner: string, ttl: string): Promise<number>;
  mixtoCacheReleaseIfOwner(key: string, now: string, owner: string): Promise<number>;
  mixtoCachePruneOne(key: string, now: string): Promise<number>;
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new AppError("config_invalid", `${name} must be a positive whole number of milliseconds`);
  }
}

/** Escapes what `SCAN MATCH` takes as a pattern, so that the prefix counts only as text. */
function escapeGlob(text: string): string {
  return text.replace(/[\\*?[\]]/g, "\\$&");
}

export function createRedisCache(options: RedisCacheOptions): RedisCache {
  assertPositiveInteger("Redis connect timeout", options.connectTimeoutMs);
  assertPositiveInteger("Redis command timeout", options.commandTimeoutMs);
  assertPositiveInteger("Redis keep-alive", options.keepAliveMs);
  const target = readRedisUrl(options.url);
  // What is said does not repeat the address: it may carry the password.
  if (target === undefined) {
    throw new AppError("config_invalid", "REDIS_URL is not a valid redis:// or rediss:// address");
  }
  const prefix = options.keyPrefix ?? REDIS_CACHE_KEY_PREFIX;

  const client = new Redis({
    host: target.host,
    port: target.port,
    db: target.db,
    ...(target.username === undefined ? {} : { username: target.username }),
    ...(target.password === undefined ? {} : { password: target.password }),
    ...(target.tls ? { tls: {} } : {}),
    // It opens no socket until the first operation: building the cache (importing the module,
    // startup, `pnpm build`) does not connect.
    lazyConnect: true,
    connectTimeout: options.connectTimeoutMs,
    keepAlive: options.keepAliveMs,
    // Each command waits for its answer at most `commandTimeoutMs`. `commandTimeout` only rejects
    // the promise; what releases the connection is `socketTimeout`: without data within that time
    // while a command is waiting, it destroys the socket and Redis connects again.
    commandTimeout: options.commandTimeoutMs,
    socketTimeout: options.commandTimeoutMs,
    // What could not be sent or was not answered is not kept for later: no queue while there is no
    // connection and no resending of what was left in flight on reconnecting. An operation given up
    // as failed is not applied later this way.
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    // Without the loading check (`INFO`) on connecting: it is one more command that could be left
    // without an answer. A Redis that is still loading answers the operation with an error, and it
    // tries again when whoever asks for it decides.
    enableReadyCheck: false,
    // It does not tell the server which client it is (`CLIENT SETINFO`): one command less on
    // connecting.
    disableClientInfo: true,
    // Between one reconnection attempt and the next more time passes each time, up to a quarter of
    // the connect deadline: that way an operation waiting for the connection gets to see several
    // attempts before giving up, and a Redis that comes back is noticed soon.
    retryStrategy: (attempt: number) =>
      Math.min(attempt * 50, Math.max(50, options.connectTimeoutMs / 4)),
  });
  // An error event with no one listening brings down the process. The failure reaches whoever asked
  // for the operation, with their error; there is nothing else to do with it here.
  client.on("error", () => {});
  for (const [name, lua] of Object.entries(SCRIPTS)) {
    client.defineCommand(COMMAND_NAMES[name as keyof typeof COMMAND_NAMES], {
      numberOfKeys: 1,
      lua: PRELUDE + lua,
    });
  }
  const commands = client as Redis & CacheCommands;

  const nowArgument = (): string => {
    if (options.now === undefined) return "";
    const at = options.now().getTime();
    if (!Number.isFinite(at)) {
      throw new AppError("config_invalid", "The cache clock returned an invalid date");
    }
    return String(Math.trunc(at));
  };
  const name = (key: string): string => prefix + key;

  function unavailable(cause: unknown, reason: "storage_operation_timeout" | "cache_unavailable") {
    return new AppError(
      "internal",
      reason === "storage_operation_timeout"
        ? "The cache did not answer in time"
        : "The cache is not available",
      {
        details: {
          reason,
          ...(reason === "storage_operation_timeout" ? { limitMs: options.commandTimeoutMs } : {}),
        },
        cause,
      },
    );
  }

  // Waits, with a deadline, for the connection to be ready. Whoever arrives with the connection
  // down does not queue a command (there is no queue): they wait here, together with the others,
  // and fail at the deadline.
  let waiting: Promise<void> | undefined;
  function ready(): Promise<void> {
    if (client.status === "ready") return Promise.resolve();
    if (client.status === "end") {
      return Promise.reject(new AppError("internal", "The cache connection is closed"));
    }
    waiting ??= new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(timer);
        client.off("ready", onReady);
        client.off("end", onEnd);
        waiting = undefined;
      };
      const onReady = () => {
        done();
        resolve();
      };
      const onEnd = () => {
        done();
        reject(new AppError("internal", "The cache connection is closed"));
      };
      client.on("ready", onReady);
      client.on("end", onEnd);
      timer = setTimeout(() => {
        done();
        // What is left halfway (the server accepted and does not answer, or did not get to accept)
        // is cut by the client itself with its deadlines and opens again on its own; here it only
        // stops being awaited.
        reject(unavailable(new Error("Connection timed out"), "storage_operation_timeout"));
      }, options.connectTimeoutMs);
      if (client.status === "wait") client.connect().catch(() => {});
    });
    return waiting;
  }

  const downMemoryMs = options.downMemoryMs ?? 0;
  const elapsed = options.elapsed ?? (() => performance.now());
  /** Until when Redis is taken as down; `undefined` while it answers. */
  let downUntil: number | undefined;
  let probing = false;

  /**
   * Lets an operation through, or fails it at once if Redis did not answer a moment ago. Says whether
   * it is the one that goes to find out if Redis is back.
   */
  function admit(): boolean {
    if (downUntil === undefined) return false;
    if (probing || elapsed() < downUntil) {
      throw unavailable(new Error("Redis did not answer a moment ago"), "cache_unavailable");
    }
    probing = true;
    return true;
  }

  async function run<T>(work: () => Promise<T>): Promise<T> {
    const probe = admit();
    try {
      await ready();
      const result = await work();
      downUntil = undefined;
      return result;
    } catch (error) {
      // An error reply is an answer: Redis is there, it refused this operation and no other.
      const answered = error instanceof Error && error.name === "ReplyError";
      if (answered) downUntil = undefined;
      else if (downMemoryMs > 0) downUntil = elapsed() + downMemoryMs;
      if (error instanceof AppError) throw error;
      const timedOut = error instanceof Error && error.message === "Command timed out";
      throw unavailable(error, timedOut ? "storage_operation_timeout" : "cache_unavailable");
    } finally {
      if (probe) probing = false;
    }
  }

  const ttlArgument = (ttl: number | undefined): string => (ttl === undefined ? "" : String(ttl));

  return {
    async get<T extends JsonValue = JsonValue>(key: string): Promise<T | undefined> {
      assertCacheKey(key);
      const now = nowArgument();
      const text = await run(() => commands.mixtoCacheGet(name(key), now));
      return text === null ? undefined : (JSON.parse(text) as T);
    },

    async set(key: string, value: JsonValue, setOptions?: CacheSetOptions): Promise<void> {
      assertCacheKey(key);
      const ttl = assertTtl(setOptions);
      const text = encodeCacheValue(value);
      const now = nowArgument();
      await run(() => commands.mixtoCacheSet(name(key), now, text, ttlArgument(ttl)));
    },

    async setIfAbsent(
      key: string,
      value: JsonValue,
      setOptions?: CacheSetOptions,
    ): Promise<boolean> {
      assertCacheKey(key);
      const ttl = assertTtl(setOptions);
      const text = encodeCacheValue(value);
      const now = nowArgument();
      const result = await run(() =>
        commands.mixtoCacheSetIfAbsent(name(key), now, text, ttlArgument(ttl)),
      );
      return result === 1;
    },

    async renewIfOwner(
      key: string,
      owner: string,
      renewOptions: { ttlMs: number },
    ): Promise<boolean> {
      assertCacheKey(key);
      const ttl = assertRenewTtl(renewOptions);
      const text = encodeCacheOwner(owner);
      const now = nowArgument();
      const result = await run(() =>
        commands.mixtoCacheRenewIfOwner(name(key), now, text, String(ttl)),
      );
      return result === 1;
    },

    async releaseIfOwner(key: string, owner: string): Promise<boolean> {
      assertCacheKey(key);
      const text = encodeCacheOwner(owner);
      const now = nowArgument();
      const result = await run(() => commands.mixtoCacheReleaseIfOwner(name(key), now, text));
      return result === 1;
    },

    async delete(key: string): Promise<void> {
      assertCacheKey(key);
      await run(() => client.del(name(key)));
    },

    /**
     * Redis deletes on its own what expires (the key carries `PEXPIREAT`), so in production there
     * is almost nothing left to clean. It walks the cache keys in batches (`SCAN`, never `KEYS`)
     * and deletes what already expired and is still there, which is what happens with an own clock.
     * It costs what it takes to walk the Redis database, once per call.
     */
    async prune(): Promise<number> {
      const now = nowArgument();
      const pattern = `${escapeGlob(prefix)}*`;
      let cursor = "0";
      let removed = 0;
      do {
        const [next, keys] = await run(() => client.scan(cursor, "MATCH", pattern, "COUNT", 500));
        cursor = next;
        if (keys.length > 0) {
          const results = await run(() =>
            Promise.all(keys.map((key) => commands.mixtoCachePruneOne(key, now))),
          );
          removed += results.reduce((sum, result) => sum + result, 0);
        }
      } while (cursor !== "0");
      return removed;
    },

    async close(): Promise<void> {
      client.disconnect();
    },
  };
}
