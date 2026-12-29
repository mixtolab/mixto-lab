/**
 * The result cache on the Redis cache, with Redis stopping to respond (task 29 of F1, ADR 0083 and
 * 0097). It needs `TEST_REDIS_URL`: without it it is skipped, unless the run demands Redis
 * (`MIXTO_TEST_REQUIRE_SERVICES=redis`): then it fails saying what is missing (ADR 0107).
 *
 * The deadline that matters here is the Redis client's, not the result cache's: the latter is left
 * a one-minute `operationMs`, so only the client can cut an operation that does not respond and
 * release its connection. Without the client deadline, the test does not advance.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRedisUrl } from "@mixto/core";
import { Redis } from "ioredis";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createRedisCache, type RedisCache } from "../cache/redis";
import type { JsonValue } from "../cache/types";
import { createDiskFileStore } from "../files/disk";
import { createManualClock } from "../testing/clock";
import { describeResultCacheDating } from "../testing/result-cache-dating";
import { describeResultCacheStale } from "../testing/result-cache-stale";
import { serviceSuite } from "../testing/services";
import { startTcpProxy, type TcpProxy } from "../testing/tcp-proxy";
import { createResultCache, type ResultKey, resultNames } from "./result-cache";

serviceSuite("redis", ["TEST_REDIS_URL"], "caché de resultados sobre Redis (servicio real)", () => {
  const url = process.env.TEST_REDIS_URL ?? "";
  const parsed = readRedisUrl(url);
  if (parsed === undefined) {
    throw new Error("TEST_REDIS_URL is not a valid redis:// address");
  }
  const redisTarget: NonNullable<typeof parsed> = parsed;
  const raw = new Redis(url);
  afterAll(async () => {
    await raw.quit();
  });
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close();
  });

  const keyOf = (text: string): ResultKey => ({
    workspaceId: randomUUID(),
    digest: createHash("sha256").update(text).digest("hex"),
  });

  async function setup() {
    const proxy: TcpProxy = await startTcpProxy({
      host: redisTarget.host,
      port: redisTarget.port,
    });
    const through = new URL(url);
    through.hostname = "127.0.0.1";
    through.port = String(proxy.port);
    const prefix = `mixto-prueba:${randomUUID()}:`;
    const cache: RedisCache = createRedisCache({
      url: through.toString(),
      connectTimeoutMs: 500,
      commandTimeoutMs: 500,
      keepAliveMs: 30_000,
      keyPrefix: prefix,
    });
    const direct: RedisCache = createRedisCache({
      url,
      connectTimeoutMs: 10_000,
      commandTimeoutMs: 10_000,
      keepAliveMs: 30_000,
      keyPrefix: prefix,
    });
    const dir = await mkdtemp(join(tmpdir(), "mixto-qres-redis-"));
    closers.push(async () => {
      await cache.close();
      await direct.close();
      await proxy.close();
      await rm(dir, { recursive: true, force: true });
      const keys = await raw.keys(`${prefix}*`);
      if (keys.length > 0) await raw.del(...keys);
    });
    return { proxy, cache, direct, dir };
  }

  // The date of what was saved, with the test clock also inside Redis.
  describeResultCacheDating("sobre Redis", async () => {
    const clock = createManualClock();
    const prefix = `mixto-prueba:${randomUUID()}:`;
    const cache = createRedisCache({
      url,
      connectTimeoutMs: 10_000,
      commandTimeoutMs: 10_000,
      keepAliveMs: 30_000,
      keyPrefix: prefix,
      now: clock.now,
    });
    return {
      cache,
      clock,
      cleanup: async () => {
        await cache.close();
        const keys = await raw.keys(`${prefix}*`);
        if (keys.length > 0) await raw.del(...keys);
      },
    };
  });

  // The expired (task 31), with the test clock also inside Redis.
  describeResultCacheStale("sobre Redis", async () => {
    const clock = createManualClock();
    const prefix = `mixto-prueba:${randomUUID()}:`;
    const cache = createRedisCache({
      url,
      connectTimeoutMs: 10_000,
      commandTimeoutMs: 10_000,
      keepAliveMs: 30_000,
      keyPrefix: prefix,
      now: clock.now,
    });
    return {
      cache,
      clock,
      cleanup: async () => {
        await cache.close();
        const keys = await raw.keys(`${prefix}*`);
        if (keys.length > 0) await raw.del(...keys);
      },
    };
  });

  describe("caché de resultados sobre Redis: una renovación que nunca responde", () => {
    it("el cliente corta la renovación y suelta su conexión; quien calcula entrega su resultado y deja el reclamo libre", async () => {
      const { proxy, cache, direct, dir } = await setup();
      const key = keyOf("renovación-que-nunca-responde");
      const flight = resultNames(key).flight;
      const results = createResultCache({
        cache,
        files: createDiskFileStore(dir),
        inlineMaxBytes: 1024,
        maxAgeMs: 24 * 3600_000,
        // The claim is renewed often; the result cache deadline is long on purpose.
        leaseMs: 600,
        operationMs: 60_000,
      });
      let finish: (value: JsonValue) => void = () => {};
      const served = results.serve({
        ...key,
        compute: () =>
          new Promise<JsonValue>((resolve) => {
            finish = resolve;
          }),
        expiresOf: () => null,
        waitMs: 60_000,
        onTimeout: () => new Error("tiempo"),
        onAbort: () => new Error("cancelada"),
      });
      // It already claimed: the claim is in Redis, in the name of whoever computes.
      await vi.waitFor(async () => expect(await direct.get(flight)).toEqual(expect.any(String)), {
        timeout: 10_000,
        interval: 10,
      });
      // Redis stops responding. The renewals that follow are left without a response: the only
      // thing that can cut them and release their connection is the client deadline.
      proxy.mode("hold-all");
      await vi.waitFor(() => expect(proxy.counts().closedByClient).toBeGreaterThanOrEqual(1), {
        timeout: 10_000,
        interval: 10,
      });
      // Redis comes back; whoever computes finishes and delivers.
      proxy.mode("pass");
      finish("listo");
      const outcome = await served;
      expect(outcome).toMatchObject({ value: "listo", origin: "computed" });
      // The claim is not left set, and what was computed is saved for whoever asks for it later.
      await vi.waitFor(async () => expect(await direct.get(flight)).toBeUndefined(), {
        timeout: 10_000,
        interval: 10,
      });
      const again = await results.serve({
        ...key,
        compute: () => {
          throw new Error("no debía calcularse");
        },
        expiresOf: () => null,
        waitMs: 60_000,
        onTimeout: () => new Error("tiempo"),
        onAbort: () => new Error("cancelada"),
      });
      expect([again.origin, again.value]).toEqual(["cache", "listo"]);
    });
  });
});
