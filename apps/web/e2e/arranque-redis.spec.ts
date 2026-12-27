import type { ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRedisUrl } from "@mixto/core";
import { closeDatabase, createDatabase, runMigrations } from "@mixto/db";
import { checkService, missingServiceMessage } from "@mixto/platform/testing/services";
import { sql } from "drizzle-orm";
import { Redis } from "ioredis";
import {
  ADMIN_DATABASE_URL,
  appEnvironment,
  FLOWS_BOOT,
  FLOWS_TICK_SECRET,
  flowsDatabaseUrl,
} from "./env";
import { expect, test } from "./fixtures";
import { lanzarApp } from "./lanzar";
import { exigirS3EnElRecorrido } from "./servicios";

/**
 * La app construida arranca con la caché en Redis, en modo servidor y en modo serverless (tarea
 * 29 de F1, ADR 0097). Se arranca la salida `standalone` de verdad, la que se despliega, contra
 * una base propia y el Redis de las pruebas (`TEST_REDIS_URL`): atiende, y una llamada de tareas
 * (que usa la caché, y arma la conexión con Redis la primera vez) funciona y deja una conexión de
 * la app en Redis. Con una dirección de Redis mal escrita no arranca y no repite la clave. El
 * modo serverless se salta sin el servicio S3 de las pruebas, como los demás recorridos de ese
 * modo.
 */
const REDIS_URL = process.env.TEST_REDIS_URL;
// Sin `TEST_REDIS_URL` el recorrido se salta, salvo que la corrida exija Redis
// (`MIXTO_TEST_REQUIRE_SERVICES=redis`): entonces falla diciendo qué falta (ADR 0107). Es la misma
// regla de las suites de vitest; `services-env` no depende de vitest ni de Playwright.
const redis = checkService("redis", ["TEST_REDIS_URL"]);

/** La base de Redis que usa solo este recorrido: así se ve qué conexión es de la app. */
const REDIS_DATABASE = 11;

function redisAddress(): string {
  const url = new URL(REDIS_URL ?? "redis://localhost:6379");
  url.pathname = `/${REDIS_DATABASE}`;
  return url.toString();
}

interface Run {
  exited: Promise<number | null>;
  output(): string;
  stop(): void;
}

function start(filesDir: string, mode: "server" | "serverless", env: Record<string, string>): Run {
  let output = "";
  const app: ChildProcess = lanzarApp({
    ...process.env,
    ...appEnvironment(filesDir, FLOWS_BOOT),
    ...(mode === "server" ? { RUN_MODE: "server", FILES_DRIVER: "disk", FILES_DIR: filesDir } : {}),
    PORT: String(FLOWS_BOOT.port),
    HOSTNAME: "localhost",
    CACHE_DRIVER: "redis",
    REDIS_URL: redisAddress(),
    ...env,
  });
  app.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  app.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  const exited = new Promise<number | null>((resolve) => app.on("exit", (code) => resolve(code)));
  return { exited, output: () => output, stop: () => app.kill("SIGTERM") };
}

async function listening(): Promise<boolean> {
  try {
    await fetch(`${FLOWS_BOOT.url}/api/health`);
    return true;
  } catch {
    return false;
  }
}

/** Espera a que atienda o a que muera, sin plazo propio: el del recorrido corta si no pasa. */
async function untilServing(run: Run): Promise<number> {
  let alive = true;
  void run.exited.then(() => {
    alive = false;
  });
  while (alive) {
    try {
      return (await fetch(`${FLOWS_BOOT.url}/api/health`)).status;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  return 0;
}

if (redis.outcome === "fail") {
  test("el servicio redis se exige y no está", () => {
    throw new Error(missingServiceMessage(redis));
  });
} else {
  test.describe("arranque con la caché en Redis", () => {
    test.skip(
      redis.outcome === "skip",
      "Sin el Redis de pruebas (TEST_REDIS_URL) no hay caché en Redis",
    );

    let filesDir = "";

    // Una base nueva en cada recorrido: la limpieza de la caché corre una vez por hora y la guarda en la
    // base, así que una llamada de tareas en una base que ya la corrió no usaría la caché.
    test.beforeEach(async () => {
      filesDir = await mkdtemp(join(tmpdir(), "mixto-arranque-redis-"));
      const admin = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
      try {
        const name = sql.identifier(FLOWS_BOOT.databaseName);
        await admin.execute(sql`drop database if exists ${name} with (force)`);
        await admin.execute(sql`create database ${name}`);
      } finally {
        await closeDatabase(admin);
      }
      const fresh = createDatabase(flowsDatabaseUrl(FLOWS_BOOT), { poolMax: 2 });
      try {
        await runMigrations(fresh);
      } finally {
        await closeDatabase(fresh);
      }
    });

    test.afterEach(async () => {
      await rm(filesDir, { recursive: true, force: true });
      const admin = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
      try {
        await admin.execute(
          sql`drop database if exists ${sql.identifier(FLOWS_BOOT.databaseName)} with (force)`,
        );
      } finally {
        await closeDatabase(admin);
      }
    });

    /** Las conexiones a Redis que están en la base de este recorrido. */
    async function connectionsToMyDatabase(): Promise<number> {
      const raw = new Redis(REDIS_URL ?? "");
      try {
        const list = await raw.client("LIST");
        return String(list)
          .split("\n")
          .filter((line) => new RegExp(`(^| )db=${REDIS_DATABASE}( |$)`).test(line)).length;
      } finally {
        raw.disconnect();
      }
    }

    const modes = ["server", "serverless"] as const;

    for (const mode of modes) {
      test.describe(`modo ${mode} con la caché en Redis`, () => {
        test("arranca, atiende, y la caché de la app habla con Redis", async () => {
          if (mode === "serverless") exigirS3EnElRecorrido(test);
          expect(readRedisUrl(redisAddress())).toBeDefined();
          const run = start(filesDir, mode, {});
          try {
            expect(await untilServing(run), run.output()).toBe(200);
            // Armar la caché no conecta: antes de la primera llamada que la usa, ninguna conexión.
            expect(await connectionsToMyDatabase()).toBe(0);
            const tick = await fetch(`${FLOWS_BOOT.url}/api/internal/tick`, {
              method: "POST",
              headers: { authorization: `Bearer ${FLOWS_TICK_SECRET}` },
            });
            expect(tick.status).toBe(200);
            // La limpieza de la caché pasó por Redis: la app tiene una conexión en su base.
            expect(await connectionsToMyDatabase()).toBeGreaterThanOrEqual(1);
          } finally {
            run.stop();
            await run.exited;
            // Redis tarda un instante en notar que la conexión se cerró: el siguiente arranque parte de cero.
            await expect.poll(connectionsToMyDatabase).toBe(0);
          }
        });
      });
    }

    test("con la dirección de Redis mal escrita no arranca, lo dice y no repite la clave", async () => {
      const run = start(filesDir, "server", {
        REDIS_URL: "redis://:clave-redis-inventada-7731@cache.example.test:nope",
      });
      expect(await run.exited).toBe(1);
      expect(await listening()).toBe(false);
      const output = run.output();
      expect(output).toContain("REDIS_URL");
      expect(output).not.toContain("clave-redis-inventada-7731");
      expect(output).not.toContain("cache.example.test");
    });
  });
}
