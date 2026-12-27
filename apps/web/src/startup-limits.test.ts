/**
 * Un tope por persona o del almacén con un valor raro detiene el arranque de la app, con la variable
 * a la vista, como cualquier otra variable de la configuración (tarea 24, ADR 0114). Se corre el
 * arranque de verdad (`instrumentation-node.ts`) en un proceso aparte: no cae callado a su valor de
 * fábrica. Las claves son inventadas.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const APP_DIR = fileURLToPath(new URL("..", import.meta.url));

const VALID: Record<string, string> = {
  DATABASE_URL: "postgres://mixto:clave@localhost:5432/mixto",
  APP_URL: "https://bi.ejemplo.test",
  AUTH_SECRET: randomBytes(48).toString("base64"),
  TICK_SECRET: randomBytes(48).toString("base64"),
  MASTER_KEY: `k1:${randomBytes(32).toString("base64")}`,
  FILES_DRIVER: "disk",
  FILES_DIR: "/var/lib/mixto/archivos",
  CACHE_DRIVER: "postgres",
  LOG_LEVEL: "error",
};

async function start(extra: Record<string, string>) {
  try {
    const { stderr } = await run(
      process.execPath,
      ["--import", "tsx", "src/instrumentation-node.ts"],
      {
        cwd: APP_DIR,
        env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", ...VALID, ...extra },
      },
    );
    return { code: 0, stderr };
  } catch (error) {
    const failed = error as { code?: number; stderr?: string };
    return { code: failed.code ?? -1, stderr: failed.stderr ?? "" };
  }
}

describe("el arranque con los topes por persona y los del almacén", { timeout: 60_000 }, () => {
  it("con los valores de fábrica, arranca", async () => {
    expect((await start({})).code).toBe(0);
  });

  it("con valores propios y sensatos, arranca", async () => {
    const result = await start({
      QUERY_MAX_PER_PERSON: "3",
      QUERY_QUEUE_PER_PERSON: "2",
      QUERY_JOBS_PER_PERSON: "5",
      MATERIALIZATION_POOL_MAX: "4",
      MATERIALIZATION_POOL_MAX_PER_SPACE: "50",
    });
    expect(result.code).toBe(0);
  });

  it.each([
    ["QUERY_MAX_PER_PERSON", "0"],
    ["QUERY_MAX_PER_PERSON", "-2"],
    ["QUERY_QUEUE_PER_PERSON", "ocho"],
    ["QUERY_JOBS_PER_PERSON", "0"],
    ["MATERIALIZATION_POOL_MAX", "0"],
    ["MATERIALIZATION_POOL_MAX_PER_SPACE", "-1"],
  ])("%s=%s detiene el arranque y dice cuál variable es", async (variable, value) => {
    const result = await start({ [variable]: value });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Invalid configuration, the app will not start");
    expect(result.stderr).toContain(variable);
  });
});
