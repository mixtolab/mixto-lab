/**
 * A Redis that did not answer is remembered (ADR 0346): the operations that follow do not wait their
 * deadline one after another. It needs `TEST_REDIS_URL` (ADR 0107).
 *
 * The test tells the two kinds of failure apart by their reason, not by measuring the machine: an
 * operation that was sent and waited fails with `storage_operation_timeout`; one that was not even
 * sent, with `cache_unavailable`. The memory is counted with the test's own clock (ADR 0168).
 */
import { randomUUID } from "node:crypto";
import { AppError, loadConfig, readRedisUrl } from "@mixto/core";
import type { DatabaseExecutor } from "@mixto/db";
import { Redis } from "ioredis";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createCacheFromConfig } from "../factory";
import { serviceSuite } from "../testing/services";
import { startTcpProxy, type TcpProxy } from "../testing/tcp-proxy";
import { createRedisCache, type RedisCache, type RedisCacheOptions } from "./redis";

const TIMED_OUT = "storage_operation_timeout";
const NOT_SENT = "cache_unavailable";
const MEMORY_MS = 60_000;

async function outcomeOf(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
    return "ok";
  } catch (error) {
    return error instanceof AppError ? error.details.reason : error;
  }
}

serviceSuite("redis", ["TEST_REDIS_URL"], "Redis que no responde: se recuerda", () => {
  const url = process.env.TEST_REDIS_URL ?? "";
  const parsed = readRedisUrl(url);
  if (parsed === undefined) {
    throw new Error("TEST_REDIS_URL is not a valid redis:// address");
  }
  const target: NonNullable<typeof parsed> = parsed;
  const raw = new Redis(url);
  const prefix = `mixto-prueba:${randomUUID()}:`;
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close();
  });
  afterAll(async () => {
    const keys = await raw.keys(`${prefix}*`);
    if (keys.length > 0) await raw.del(...keys);
    await raw.quit();
  });

  async function through(): Promise<{ proxy: TcpProxy; address: string }> {
    const proxy = await startTcpProxy({ host: target.host, port: target.port });
    closers.push(() => proxy.close());
    const address = new URL(url);
    address.hostname = "127.0.0.1";
    address.port = String(proxy.port);
    return { proxy, address: address.toString() };
  }

  async function setup(extra: Partial<RedisCacheOptions> = {}) {
    const { proxy, address } = await through();
    let at = 0;
    const cache: RedisCache = createRedisCache({
      url: address,
      connectTimeoutMs: 300,
      commandTimeoutMs: 300,
      keepAliveMs: 30_000,
      keyPrefix: prefix,
      downMemoryMs: MEMORY_MS,
      elapsed: () => at,
      ...extra,
    });
    closers.push(() => cache.close());
    const pass = (ms: number) => {
      at += ms;
    };
    return { proxy, cache, pass };
  }

  const every = (cache: RedisCache): Promise<unknown>[] => [
    outcomeOf(cache.get("a")),
    outcomeOf(cache.set("a", 1)),
    outcomeOf(cache.setIfAbsent("a", "o", { ttlMs: 1000 })),
    outcomeOf(cache.renewIfOwner("a", "o", { ttlMs: 1000 })),
    outcomeOf(cache.releaseIfOwner("a", "o")),
    outcomeOf(cache.delete("a")),
    outcomeOf(cache.prune()),
  ];

  describe.each(["hold-all", "down"] as const)("con Redis en %s", (failure) => {
    const cut = async (proxy: TcpProxy) => {
      if (failure === "down") await proxy.down();
      else proxy.mode("hold-all");
    };
    const restore = async (proxy: TcpProxy) => {
      if (failure === "down") await proxy.up();
      else {
        // The client closes the connection that did not answer; only then does Redis "come back".
        await vi.waitFor(() => expect(proxy.counts().closedByClient).toBeGreaterThanOrEqual(1), {
          timeout: 10_000,
          interval: 10,
        });
        proxy.mode("pass");
      }
    };

    it("la primera operación espera su plazo y las siguientes fallan sin enviarse", async () => {
      const { proxy, cache } = await setup();
      await cache.set("a", 1);
      await cut(proxy);
      expect(await outcomeOf(cache.get("a"))).not.toBe("ok");
      expect(await Promise.all(every(cache))).toEqual(Array(7).fill(NOT_SENT));
    });

    it("pasado el tiempo prueba una sola operación; las demás no esperan, y vuelve a recordar", async () => {
      const { proxy, cache, pass } = await setup();
      await cache.set("a", 1);
      await cut(proxy);
      await outcomeOf(cache.get("a"));
      pass(MEMORY_MS - 1);
      expect(await outcomeOf(cache.get("a"))).toBe(NOT_SENT);
      pass(1);
      const three = await Promise.all([
        outcomeOf(cache.get("a")),
        outcomeOf(cache.get("b")),
        outcomeOf(cache.get("c")),
      ]);
      expect(three[0]).not.toBe("ok");
      expect(three.slice(1)).toEqual([NOT_SENT, NOT_SENT]);
      // The probe failed: the time counts again from it.
      expect(await outcomeOf(cache.get("a"))).toBe(NOT_SENT);
    });

    it("cuando Redis vuelve, la prueba responde y todo vuelve a pasar", async () => {
      const { proxy, cache, pass } = await setup();
      await cache.set("a", 1);
      await cut(proxy);
      await outcomeOf(cache.get("a"));
      await restore(proxy);
      // Still remembered, although Redis is already back.
      expect(await outcomeOf(cache.get("a"))).toBe(NOT_SENT);
      pass(MEMORY_MS);
      expect(await cache.get("a")).toBe(1);
      expect(await Promise.all([cache.get("a"), cache.get("a"), cache.get("a")])).toEqual([
        1, 1, 1,
      ]);
    });
  });

  it("una respuesta de error no se recuerda como caída; el silencio de después, sí", async () => {
    const { proxy, cache } = await setup();
    // A key of another type: the script gets an error reply from Redis.
    await raw.set(`${prefix}text`, "plain");
    await cache.set("a", 1);
    expect(await outcomeOf(cache.get("text"))).toBe(NOT_SENT);
    expect(await cache.get("a")).toBe(1);
    proxy.mode("hold-all");
    expect(await outcomeOf(cache.get("a"))).toBe(TIMED_OUT);
    expect(await outcomeOf(cache.get("a"))).toBe(NOT_SENT);
  });

  it("solo recuerda quien pide `downMemoryMs`: sin él cada operación espera su plazo", async () => {
    const without = await setup({ downMemoryMs: 0 });
    const remembering = await setup();
    for (const { proxy, cache } of [without, remembering]) {
      await cache.set("a", 1);
      proxy.mode("hold-all");
      expect(await outcomeOf(cache.get("a"))).toBe(TIMED_OUT);
    }
    expect(await outcomeOf(without.cache.get("a"))).toBe(TIMED_OUT);
    expect(await outcomeOf(remembering.cache.get("a"))).toBe(NOT_SENT);
  });

  it("la caché de la instalación lo recuerda", async () => {
    const { proxy, address } = await through();
    const config = loadConfig({
      DATABASE_URL: "postgres://app:app@127.0.0.1:1/app",
      APP_URL: "https://bi.example.test",
      AUTH_SECRET: "a".repeat(32),
      TICK_SECRET: "b".repeat(32),
      MASTER_KEY: "k1:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
      RUN_MODE: "server",
      FILES_DRIVER: "disk",
      FILES_DIR: "/tmp/mixto-files",
      CACHE_DRIVER: "redis",
      REDIS_URL: address,
      REDIS_COMMAND_TIMEOUT_SECONDS: "1",
    });
    const cache = createCacheFromConfig(config, {} as DatabaseExecutor) as RedisCache;
    closers.push(() => cache.close());
    await cache.get("a");
    proxy.mode("hold-all");
    expect(await outcomeOf(cache.get("a"))).toBe(TIMED_OUT);
    expect(await outcomeOf(cache.get("a"))).toBe(NOT_SENT);
  });
});
