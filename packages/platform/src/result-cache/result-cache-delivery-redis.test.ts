/**
 * What those waiting for a computation receive (ADR 0130), with two instances of the result cache,
 * each with its own Redis client on the same service. It needs `TEST_REDIS_URL`: without it it is
 * skipped, unless the run demands Redis (`MIXTO_TEST_REQUIRE_SERVICES=redis`): then it fails saying
 * what is missing (ADR 0107).
 */
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { afterAll } from "vitest";
import { createRedisCache } from "../cache/redis";
import { createManualClock } from "../testing/clock";
import { describeResultCacheDelivery } from "../testing/result-cache-delivery";
import { serviceSuite } from "../testing/services";

serviceSuite("redis", ["TEST_REDIS_URL"], "caché de resultados sobre Redis (entrega)", () => {
  const url = process.env.TEST_REDIS_URL ?? "";
  const raw = new Redis(url);
  afterAll(async () => {
    await raw.quit();
  });

  describeResultCacheDelivery("sobre Redis", async () => {
    const clock = createManualClock();
    const prefix = `mixto-prueba:${randomUUID()}:`;
    const client = () =>
      createRedisCache({
        url,
        connectTimeoutMs: 10_000,
        commandTimeoutMs: 10_000,
        keepAliveMs: 30_000,
        keyPrefix: prefix,
        now: clock.now,
      });
    const cache = client();
    const peer = client();
    return {
      cache,
      peer,
      clock,
      cleanup: async () => {
        await cache.close();
        await peer.close();
        const keys = await raw.keys(`${prefix}*`);
        if (keys.length > 0) await raw.del(...keys);
      },
    };
  });
});
