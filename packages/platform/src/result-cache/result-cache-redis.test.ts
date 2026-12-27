/**
 * La caché de resultados sobre la caché en Redis, con Redis dejando de responder (tarea 29 de F1,
 * ADR 0083 y 0097). Necesita `TEST_REDIS_URL`: sin ella se salta, salvo que la corrida exija Redis
 * (`MIXTO_TEST_REQUIRE_SERVICES=redis`): entonces falla diciendo qué falta (ADR 0107).
 *
 * El plazo que importa aquí es el del cliente de Redis, no el de la caché de resultados: se le
 * deja a ésta `operationMs` de un minuto, así que solo el cliente puede cortar una operación que
 * no responde y soltar su conexión. Sin el plazo del cliente, la prueba no avanza.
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

  // La fecha de lo guardado, con el reloj de la prueba también dentro de Redis.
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

  // Lo vencido (tarea 31), con el reloj de la prueba también dentro de Redis.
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
        // El reclamo se renueva a menudo; el plazo de la caché de resultados es largo a propósito.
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
      // Ya reclamó: el reclamo está en Redis, a nombre de quien calcula.
      await vi.waitFor(async () => expect(await direct.get(flight)).toEqual(expect.any(String)), {
        timeout: 10_000,
        interval: 10,
      });
      // Redis deja de responder. Las renovaciones que siguen quedan sin respuesta: lo único que
      // puede cortarlas y soltar su conexión es el plazo del cliente.
      proxy.mode("hold-all");
      await vi.waitFor(() => expect(proxy.counts().closedByClient).toBeGreaterThanOrEqual(1), {
        timeout: 10_000,
        interval: 10,
      });
      // Redis vuelve; quien calcula termina y entrega.
      proxy.mode("pass");
      finish("listo");
      const outcome = await served;
      expect(outcome).toMatchObject({ value: "listo", origin: "computed" });
      // El reclamo no queda puesto, y lo calculado está guardado para quien lo pida después.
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
