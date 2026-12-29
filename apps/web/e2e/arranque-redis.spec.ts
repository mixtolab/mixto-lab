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
 * The built app starts with the cache in Redis, in server mode and in serverless mode (task 29 of
 * F1, ADR 0097). The real `standalone` output, the one that is deployed, is started against a
 * database of its own and the test Redis (`TEST_REDIS_URL`): it serves, and a tasks call (which
 * uses the cache, and builds the Redis connection the first time) works and leaves a connection of
 * the app in Redis. With a badly written Redis address it does not start and does not repeat the
 * password. Serverless mode is skipped without the test S3 service, like the other walkthroughs of
 * that mode.
 */
const REDIS_URL = process.env.TEST_REDIS_URL;
// Without `TEST_REDIS_URL` the walkthrough is skipped, unless the run requires Redis
// (`MIXTO_TEST_REQUIRE_SERVICES=redis`): then it fails saying what is missing (ADR 0107). It is the
// same rule as the vitest suites; `services-env` does not depend on vitest or on Playwright.
const redis = checkService("redis", ["TEST_REDIS_URL"]);

/**
 * The Redis database only this walkthrough uses: that way it is seen which connection is the app's.
 */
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

/**
 * Waits for it to serve or to die, without a deadline of its own: the walkthrough's cuts if it does
 * not happen.
 */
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

    // A new database in each walkthrough: the cache cleanup runs once an hour and saves it in the
    // database, so a tasks call on a database that already ran it would not use the cache.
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

    /** The Redis connections that are on this walkthrough's database. */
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
            // Building the cache does not connect: before the first call that uses it, no
            // connection.
            expect(await connectionsToMyDatabase()).toBe(0);
            const tick = await fetch(`${FLOWS_BOOT.url}/api/internal/tick`, {
              method: "POST",
              headers: { authorization: `Bearer ${FLOWS_TICK_SECRET}` },
            });
            expect(tick.status).toBe(200);
            // The cache cleanup went through Redis: the app has a connection on its database.
            expect(await connectionsToMyDatabase()).toBeGreaterThanOrEqual(1);
          } finally {
            run.stop();
            await run.exited;
            // Redis takes an instant to notice the connection closed: the next start begins from zero.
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
