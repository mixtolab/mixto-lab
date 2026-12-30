/**
 * Redis cache (task 29 of F1, ADR 0097). The conformance suite runs against a real Redis:
 * `TEST_REDIS_URL` (for example `redis://localhost:6558`). If it is missing, those tests are
 * skipped, unless the run demands Redis (`MIXTO_TEST_REQUIRE_SERVICES=redis`, which CI and the local
 * check set): then they fail saying what is missing (ADR 0107).
 *
 * Each test uses its own key prefix and never empties the database: other files and other threads
 * may be using the same Redis at once.
 */
import { randomUUID } from "node:crypto";
import { AppError, loadConfig, readRedisUrl } from "@mixto/core";
import { closeDatabase, createDatabase } from "@mixto/db";
import { Redis } from "ioredis";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createCacheFromConfig } from "../factory";
import { describeCacheConformance } from "../testing/cache-conformance";
import { createManualClock } from "../testing/clock";
import { serviceSuite } from "../testing/services";
import { startTcpProxy, type TcpProxy } from "../testing/tcp-proxy";
import {
  createRedisCache,
  REDIS_CACHE_KEY_PREFIX,
  type RedisCache,
  type RedisCacheOptions,
} from "./redis";

/** Generous deadlines: the tests that expect a failure pass their own, short ones. */
const PLAZOS = { connectTimeoutMs: 10_000, commandTimeoutMs: 10_000, keepAliveMs: 30_000 };

const freshPrefix = (): string => `mixto-prueba:${randomUUID()}:`;

/** Deletes only the keys of a prefix. */
async function wipe(raw: Redis, prefix: string): Promise<void> {
  const keys = await raw.keys(`${prefix.replace(/[\\*?[\]]/g, "\\$&")}*`);
  if (keys.length > 0) await raw.del(...keys);
}

/** A cache's failures never repeat the address or its password, anywhere in the error. */
function everythingAbout(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    parts.push(current.name, current.message, current.stack ?? "");
    if (current instanceof AppError) parts.push(JSON.stringify(current.details));
    current = current.cause;
  }
  return parts.join("\n");
}

serviceSuite("redis", ["TEST_REDIS_URL"], "caché en Redis (servicio real)", () => {
  const url = process.env.TEST_REDIS_URL ?? "";
  const parsed = readRedisUrl(url);
  if (parsed === undefined) {
    throw new Error("TEST_REDIS_URL is not a valid redis:// address");
  }
  const redisTarget: NonNullable<typeof parsed> = parsed;
  const raw = new Redis(url, { lazyConnect: false });
  afterAll(async () => {
    await raw.quit();
  });
  const opened: RedisCache[] = [];
  const open = (extra: Partial<RedisCacheOptions> = {}): RedisCache => {
    const cache = createRedisCache({ url, ...PLAZOS, ...extra });
    opened.push(cache);
    return cache;
  };
  afterEach(async () => {
    await Promise.all(opened.splice(0).map((cache) => cache.close()));
  });

  describeCacheConformance(
    "en Redis",
    async () => {
      const clock = createManualClock();
      const prefix = freshPrefix();
      return {
        cache: open({ keyPrefix: prefix, now: clock.now }),
        clock,
        sibling: () => open({ keyPrefix: prefix, now: clock.now }),
        cleanup: () => wipe(raw, prefix),
      };
    },
    { shared: true },
  );

  describe("caché en Redis: sin reloj propio, el reloj es el de Redis", () => {
    const withPrefix = () => {
      const prefix = freshPrefix();
      return { prefix, cache: open({ keyPrefix: prefix }), done: () => wipe(raw, prefix) };
    };

    async function serverNow(): Promise<number> {
      const [seconds, micros] = await raw.time();
      return Number(seconds) * 1000 + Math.floor(Number(micros) / 1000);
    }

    it("el vencimiento es el de Redis más el plazo, y Redis lo guarda como plazo de la clave", async () => {
      const { prefix, cache, done } = withPrefix();
      const before = await serverNow();
      await cache.set("k", "v", { ttlMs: 60_000 });
      const after = await serverNow();
      const expires = Number(await raw.hget(`${prefix}k`, "e"));
      expect(expires).toBeGreaterThanOrEqual(before + 60_000);
      expect(expires).toBeLessThanOrEqual(after + 60_000);
      // The key itself expires in Redis at that instant: it does not depend on someone cleaning it.
      const left = await raw.pttl(`${prefix}k`);
      expect(left).toBeGreaterThan(0);
      expect(left).toBeLessThanOrEqual(60_000);
      // Without a deadline, neither a saved expiry nor a key deadline.
      await cache.set("eterna", 1);
      expect(await raw.hget(`${prefix}eterna`, "e")).toBeNull();
      expect(await raw.pttl(`${prefix}eterna`)).toBe(-1);
      // Renewing a claim without a deadline gives it both.
      await cache.setIfAbsent("reclamo", "A");
      const renewedAfter = await serverNow();
      expect(await cache.renewIfOwner("reclamo", "A", { ttlMs: 30_000 })).toBe(true);
      expect(Number(await raw.hget(`${prefix}reclamo`, "e"))).toBeGreaterThanOrEqual(
        renewedAfter + 30_000,
      );
      expect(await raw.pttl(`${prefix}reclamo`)).toBeGreaterThan(0);
      await done();
    });

    it("el reloj de este proceso no cuenta: adelantarlo o atrasarlo no cambia lo que vale", async () => {
      const { cache, done } = withPrefix();
      await cache.setIfAbsent("reclamo", "A", { ttlMs: 60_000 });
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        // A year ahead: for this process the claim expired long ago; for Redis, not.
        vi.setSystemTime(new Date(Date.now() + 365 * 24 * 3600_000));
        expect(await cache.get("reclamo")).toBe("A");
        expect(await cache.setIfAbsent("reclamo", "B", { ttlMs: 60_000 })).toBe(false);
        expect(await cache.renewIfOwner("reclamo", "A", { ttlMs: 60_000 })).toBe(true);
        // And a year back.
        vi.setSystemTime(new Date(Date.now() - 2 * 365 * 24 * 3600_000));
        expect(await cache.get("reclamo")).toBe("A");
        expect(await cache.releaseIfOwner("reclamo", "A")).toBe(true);
      } finally {
        vi.useRealTimers();
      }
      await done();
    });

    it("lo que vence lo borra Redis solo, y mientras tanto no se devuelve", async () => {
      const { prefix, cache, done } = withPrefix();
      await cache.set("corta", "v", { ttlMs: 30 });
      // The fact is waited for (that Redis deletes it), not a time: the limit is only the test's.
      await vi.waitFor(async () => expect(await raw.exists(`${prefix}corta`)).toBe(0), {
        timeout: 10_000,
        interval: 10,
      });
      expect(await cache.get("corta")).toBeUndefined();
      expect(await cache.setIfAbsent("corta", "otra")).toBe(true);
      await done();
    });

    it("dos clientes reclaman, renuevan y sueltan a la vez: uno solo gana cada vez", async () => {
      const prefix = freshPrefix();
      const one = open({ keyPrefix: prefix });
      const two = open({ keyPrefix: prefix });
      for (let round = 0; round < 25; round += 1) {
        const key = `carrera-${round}`;
        const claims = await Promise.all(
          Array.from({ length: 10 }, (_, i) =>
            (i % 2 === 0 ? one : two).setIfAbsent(key, `dueño-${i}`, { ttlMs: 60_000 }),
          ),
        );
        expect(claims.filter(Boolean)).toHaveLength(1);
        const winner = `dueño-${claims.findIndex(Boolean)}`;
        const settled = await Promise.all(
          Array.from({ length: 10 }, (_, i) => {
            const cache = i % 2 === 0 ? one : two;
            return i % 5 === 0
              ? cache.releaseIfOwner(key, `dueño-${i}`)
              : cache.renewIfOwner(key, `dueño-${i}`, { ttlMs: 60_000 });
          }),
        );
        // Only whoever has the winner's name manages it; the others neither renew nor release.
        const index = Number(winner.slice("dueño-".length));
        expect(settled.map(Boolean)).toEqual(Array.from({ length: 10 }, (_, i) => i === index));
      }
      await wipe(raw, prefix);
    });

    it("los scripts se vuelven a cargar solos si Redis olvidó su caché de scripts", async () => {
      const { cache, done } = withPrefix();
      await cache.setIfAbsent("k", "A", { ttlMs: 60_000 });
      await raw.script("FLUSH");
      expect(await cache.renewIfOwner("k", "A", { ttlMs: 60_000 })).toBe(true);
      await raw.script("FLUSH");
      expect(await cache.get("k")).toBe("A");
      await raw.script("FLUSH");
      expect(await cache.releaseIfOwner("k", "A")).toBe(true);
      await done();
    });

    it("la limpieza solo mira las claves de su prefijo, aunque traiga signos de patrón", async () => {
      const base = randomUUID();
      const clock = createManualClock();
      const patterned = open({ keyPrefix: `${base}[a-z]*:`, now: clock.now });
      const neighbour = open({ keyPrefix: `${base}b:`, now: clock.now });
      await neighbour.set("vencida", 1, { ttlMs: 1000 });
      clock.advance(1000);
      // Without escaping, the first's pattern would reach the neighbor and delete theirs.
      expect(await patterned.prune()).toBe(0);
      expect(await raw.exists(`${base}b:vencida`)).toBe(1);
      expect(await neighbour.prune()).toBe(1);
      expect(await raw.exists(`${base}b:vencida`)).toBe(0);
    });

    it("la limpieza recorre por tandas: borra todo lo vencido y deja lo vigente", async () => {
      const prefix = freshPrefix();
      const clock = createManualClock();
      const cache = open({ keyPrefix: prefix, now: clock.now });
      for (let i = 0; i < 1300; i += 1) await cache.set(`vence-${i}`, i, { ttlMs: 1000 });
      await cache.set("sigue", "v", { ttlMs: 60_000 });
      clock.advance(1000);
      expect(await cache.prune()).toBe(1300);
      expect(await cache.prune()).toBe(0);
      expect(await cache.get("sigue")).toBe("v");
      await wipe(raw, prefix);
    });

    it("sin la caché de otro prefijo en medio: lo de un prefijo no aparece en otro", async () => {
      const a = open({ keyPrefix: freshPrefix() });
      const b = open({ keyPrefix: freshPrefix() });
      await a.set("k", 1);
      expect(await b.get("k")).toBeUndefined();
      await a.delete("k");
    });
  });

  describe("caché en Redis: armada desde la configuración, en modo servidor y serverless", () => {
    const base = {
      DATABASE_URL: "postgres://app:app@127.0.0.1:1/app",
      APP_URL: "https://bi.example.test",
      AUTH_SECRET: "a".repeat(32),
      TICK_SECRET: "b".repeat(32),
      MASTER_KEY: "k1:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
      CACHE_DRIVER: "redis",
      REDIS_URL: url,
    };
    const modes = {
      server: { ...base, RUN_MODE: "server", FILES_DRIVER: "disk", FILES_DIR: "/tmp/mixto-files" },
      serverless: {
        ...base,
        RUN_MODE: "serverless",
        FILES_DRIVER: "s3",
        S3_ENDPOINT: "https://files.example.test",
        S3_REGION: "region-1",
        S3_BUCKET: "mixto",
        S3_ACCESS_KEY_ID: "id",
        S3_SECRET_ACCESS_KEY: "secret",
        // Without it serverless mode does not start (ADR 0133).
        CLIENT_IP_HEADER: "x-direccion-inventada",
      },
    };

    for (const [mode, env] of Object.entries(modes)) {
      it(`en modo ${mode}: la caché de la configuración guarda, reclama, renueva y suelta de verdad`, async () => {
        const config = loadConfig({ ...env, REDIS_COMMAND_TIMEOUT_SECONDS: "3" });
        // The Redis cache does not touch the database: the database client never gets to connect.
        const db = createDatabase(config.DATABASE_URL, { poolMax: 1 });
        const cache = createCacheFromConfig(config, db);
        const key = `arranque-${mode}-${randomUUID()}`;
        try {
          await cache.set(key, { modo: mode });
          expect(await cache.get(key)).toEqual({ modo: mode });
          expect(await cache.setIfAbsent(`${key}:reclamo`, "A", { ttlMs: 60_000 })).toBe(true);
          expect(await cache.renewIfOwner(`${key}:reclamo`, "A", { ttlMs: 60_000 })).toBe(true);
          expect(await cache.releaseIfOwner(`${key}:reclamo`, "A")).toBe(true);
          // It lives in Redis, with the factory prefix.
          expect(await raw.exists(`${REDIS_CACHE_KEY_PREFIX}${key}`)).toBe(1);
        } finally {
          await cache.delete(key);
          if ("close" in cache && typeof cache.close === "function") await cache.close();
          await closeDatabase(db);
        }
      });
    }

    it("sin dirección no se arma, y lo dice sin repetir nada", async () => {
      const config = loadConfig(modes.server);
      const db = createDatabase(config.DATABASE_URL, { poolMax: 1 });
      try {
        expect(() => createCacheFromConfig({ ...config, REDIS_URL: undefined }, db)).toThrow(
          expect.objectContaining({ code: "config_invalid" }),
        );
      } finally {
        await closeDatabase(db);
      }
    });
  });

  describe("caché en Redis: un Redis que no responde (ADR 0083, ADR 0088)", () => {
    let proxy: TcpProxy | undefined;
    afterEach(async () => {
      await proxy?.close();
      proxy = undefined;
    });

    async function behindProxy(extra: Partial<RedisCacheOptions> = {}) {
      proxy = await startTcpProxy({ host: redisTarget.host, port: redisTarget.port });
      const prefix = freshPrefix();
      const through = new URL(url);
      through.hostname = "127.0.0.1";
      through.port = String(proxy.port);
      // The deadlines are the test's (short so as not to wait): without a deadline in the client,
      // none of these operations returns, and it is the test itself that passes its limit.
      const cache = open({
        url: through.toString(),
        connectTimeoutMs: 400,
        commandTimeoutMs: 400,
        keyPrefix: prefix,
        ...extra,
      });
      // To look at what happened, directly and by another path.
      const direct = open({ keyPrefix: prefix });
      return { cache, direct, prefix, proxy };
    }

    async function untilClosedByClient(at: TcpProxy, count: number): Promise<void> {
      await vi.waitFor(() => expect(at.counts().closedByClient).toBeGreaterThanOrEqual(count), {
        timeout: 10_000,
        interval: 10,
      });
    }

    it("un comando sin respuesta falla por su plazo, cierra su conexión y la siguiente operación anda", async () => {
      const { cache, proxy: at, prefix } = await behindProxy();
      await cache.set("antes", 1);
      expect(at.counts().closedByClient).toBe(0);
      at.mode("hold-all");
      const failure = await cache.renewIfOwner("reclamo", "A", { ttlMs: 1000 }).catch((e) => e);
      expect(failure).toBeInstanceOf(AppError);
      expect(failure).toMatchObject({
        code: "internal",
        details: { reason: "storage_operation_timeout", limitMs: 400 },
      });
      // The connection that did not answer was closed on the client side: it does not stay taken.
      await untilClosedByClient(at, 1);
      at.mode("pass");
      // What was saved before is still there, and the cache works again through a new connection.
      expect(await cache.get("antes")).toBe(1);
      expect(await cache.setIfAbsent("despues", "A", { ttlMs: 60_000 })).toBe(true);
      expect(at.counts().accepted).toBeGreaterThanOrEqual(2);
      await wipe(raw, prefix);
    });

    it("lo que no se pudo contestar no se aplica después, al volver el servicio", async () => {
      const { cache, direct, proxy: at, prefix } = await behindProxy();
      await cache.set("antes", 1);
      at.mode("hold-all");
      // These two do not leave the machine: the middleman keeps them and the connection closes.
      const results = await Promise.allSettled([
        cache.set("tarde", "no debe llegar"),
        cache.setIfAbsent("reclamo-tarde", "A", { ttlMs: 60_000 }),
      ]);
      expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
      await untilClosedByClient(at, 1);
      at.mode("pass");
      // A new operation forces the new connection; nothing from before is resent.
      expect(await cache.get("antes")).toBe(1);
      expect(await direct.get("tarde")).toBeUndefined();
      expect(await direct.get("reclamo-tarde")).toBeUndefined();
      expect(await direct.setIfAbsent("reclamo-tarde", "B", { ttlMs: 60_000 })).toBe(true);
      await wipe(raw, prefix);
    });

    it("si la respuesta se perdió pero el servicio sí ejecutó, el reclamo queda puesto, es de su dueño y vence solo", async () => {
      const { cache, direct, proxy: at, prefix } = await behindProxy();
      // With the scripts already loaded: the first time, Redis answers that it does not know them
      // and the client sends them in a second step, which this test does not want to mix in.
      await cache.setIfAbsent("calentar", "A", { ttlMs: 60_000 });
      at.mode("hold-replies");
      await expect(cache.setIfAbsent("reclamo", "A", { ttlMs: 60_000 })).rejects.toMatchObject({
        details: { reason: "storage_operation_timeout" },
      });
      await untilClosedByClient(at, 1);
      at.mode("pass");
      // Redis executed it: nobody else takes it while it holds, and its owner can release it. It is
      // what ADR 0075 says: a query that waits, or that its owner takes up again; never a lost
      // value.
      expect(await direct.setIfAbsent("reclamo", "B", { ttlMs: 60_000 })).toBe(false);
      expect(await raw.pttl(`${prefix}reclamo`)).toBeGreaterThan(0);
      expect(await cache.renewIfOwner("reclamo", "A", { ttlMs: 60_000 })).toBe(true);
      expect(await cache.releaseIfOwner("reclamo", "A")).toBe(true);
      expect(await direct.setIfAbsent("reclamo", "B", { ttlMs: 60_000 })).toBe(true);
      await wipe(raw, prefix);
    });

    it("un servicio que acepta y no contesta, desde antes de conectar, también corta por su plazo", async () => {
      const { cache, proxy: at, prefix } = await behindProxy();
      at.mode("hold-all");
      await expect(cache.get("k")).rejects.toMatchObject({
        details: { reason: "storage_operation_timeout" },
      });
      await untilClosedByClient(at, 1);
      at.mode("pass");
      await cache.set("k", "v");
      expect(await cache.get("k")).toBe("v");
      await wipe(raw, prefix);
    });

    it("un Redis que se cae y vuelve: las operaciones fallan a la vista y después andan, sin perder lo guardado", async () => {
      const { cache, proxy: at, prefix } = await behindProxy();
      await cache.set("guardada", { valor: 1 });
      await cache.setIfAbsent("reclamo", "A", { ttlMs: 60_000 });
      await at.down();
      for (const operation of [
        () => cache.get("guardada"),
        () => cache.set("nueva", 1),
        () => cache.setIfAbsent("otro", "B", { ttlMs: 60_000 }),
        () => cache.renewIfOwner("reclamo", "A", { ttlMs: 60_000 }),
        () => cache.releaseIfOwner("reclamo", "A"),
        () => cache.prune(),
      ]) {
        const failure = await operation().then(
          () => undefined,
          (error) => error,
        );
        expect(failure).toBeInstanceOf(AppError);
        expect(failure).toMatchObject({ code: "internal" });
      }
      await at.up();
      expect(await cache.get("guardada")).toEqual({ valor: 1 });
      // The claim kept belonging to its owner: what failed did not touch it.
      expect(await cache.renewIfOwner("reclamo", "A", { ttlMs: 60_000 })).toBe(true);
      expect(await cache.get("nueva")).toBeUndefined();
      await wipe(raw, prefix);
    });

    it("armar la caché no abre ninguna conexión: la primera operación la abre", async () => {
      const { cache, proxy: at } = await behindProxy();
      await new Promise((resolve) => setImmediate(resolve));
      expect(at.counts().accepted).toBe(0);
      await cache.get("k");
      expect(at.counts().accepted).toBe(1);
    });

    it("muchas operaciones a la vez con la conexión caída esperan juntas y fallan sin acumular oyentes", async () => {
      const { cache, proxy: at } = await behindProxy();
      await cache.get("k");
      await at.down();
      const warnings: Error[] = [];
      const listener = (warning: Error) => warnings.push(warning);
      process.on("warning", listener);
      try {
        const results = await Promise.allSettled(
          Array.from({ length: 50 }, (_, i) => cache.get(`k${i}`)),
        );
        expect(results.every((r) => r.status === "rejected")).toBe(true);
        await new Promise((resolve) => setImmediate(resolve));
      } finally {
        process.off("warning", listener);
      }
      expect(warnings.map((w) => w.name)).not.toContain("MaxListenersExceededWarning");
    });
  });
});

describe("caché en Redis: lo que no necesita un servicio", () => {
  it("una dirección mal formada o un plazo que no es un entero positivo no arrancan, sin repetir la clave", () => {
    for (const url of [
      "cache.example.test:6379",
      "http://:clave-inventada-7731@cache.example.test",
      "redis://:clave-inventada-7731@cache.example.test:99999",
      "redis://:clave-inventada-7731@cache.example.test/otra",
    ]) {
      let failure: unknown;
      try {
        createRedisCache({ url, ...PLAZOS });
      } catch (error) {
        failure = error;
      }
      expect(failure).toMatchObject({ code: "config_invalid" });
      expect(everythingAbout(failure)).not.toContain("clave-inventada-7731");
      expect(everythingAbout(failure)).not.toContain("cache.example.test");
    }
    for (const field of ["connectTimeoutMs", "commandTimeoutMs", "keepAliveMs"] as const) {
      for (const bad of [0, -1, 1.5, Number.NaN]) {
        expect(() =>
          createRedisCache({ url: "redis://cache.example.test", ...PLAZOS, [field]: bad }),
        ).toThrow(expect.objectContaining({ code: "config_invalid" }));
      }
    }
  });

  it("con el servidor inalcanzable, el error de una operación no trae la dirección ni la clave (redis y rediss)", async () => {
    for (const scheme of ["redis", "rediss"]) {
      const cache = createRedisCache({
        url: `${scheme}://usuario-inventado:clave-inventada-7731@127.0.0.1:1/0`,
        connectTimeoutMs: 300,
        commandTimeoutMs: 300,
        keepAliveMs: 30_000,
      });
      try {
        const failure = await cache.get("k").catch((error) => error);
        expect(failure).toBeInstanceOf(AppError);
        const text = everythingAbout(failure);
        expect(text).not.toContain("clave-inventada-7731");
        expect(text).not.toContain("usuario-inventado");
      } finally {
        await cache.close();
      }
    }
  });
});
