/**
 * La app abre su pool con los plazos de su configuración (ADR 0088): lo que dicen las variables de
 * entorno es lo que corta el pool. Sin esto, la app podría volver a un pool sin plazos con todas
 * las pruebas del pool en verde, porque esas abren el suyo a mano.
 *
 * La configuración sale de `loadConfig` con variables de texto, como al arrancar. La base pasa por
 * el intermediario que deja de responder (`startStallingProxy`).
 *
 * Ninguna operación sana corre contra un plazo que un reloj pueda alcanzar (punto 3,
 * ADR 0115): los plazos de la configuración son los más largos que admite (de minutos y horas), y
 * los relojes que el pool arma con ellos no corren (`controlDeadlines`). Lo sano (abrir la
 * conexión, `select 1`) nunca se corta, por ocupada que esté la máquina. Lo que el intermediario
 * trabó solo lo termina su plazo: la prueba lo ve armado, y dice con qué variable se armó.
 */
import { type AppConfig, loadConfig } from "@mixto/core";
import {
  closeDatabase,
  type Database,
  STATEMENT_TIMEOUT_REASON,
  withQueryDeadline,
} from "@mixto/db";
import {
  controlDeadlines,
  createTestDatabase,
  type DeadlineClock,
  type StallingProxy,
  startStallingProxy,
  type TestDatabase,
} from "@mixto/db/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "./db";

const config = vi.hoisted((): { current: AppConfig | undefined } => ({ current: undefined }));
vi.mock("./config", () => ({
  getConfig: () => {
    if (config.current === undefined) throw new Error("The test configuration is not ready");
    return config.current;
  },
}));

/** Lo más que admite cada variable (`config.ts`): en segundos, y su equivalente en milisegundos. */
const CONNECT_SECONDS = 599;
const QUERY_SECONDS = 3599;
const LONG_SECONDS = 86_399;
const CONNECT_MS = CONNECT_SECONDS * 1000;
const QUERY_MS = QUERY_SECONDS * 1000;
const LONG_MS = LONG_SECONDS * 1000;

let test: TestDatabase;
let proxy: StallingProxy;
let clock: DeadlineClock;

beforeAll(async () => {
  clock = controlDeadlines([CONNECT_MS, QUERY_MS, LONG_MS]);
  test = await createTestDatabase();
  proxy = await startStallingProxy(test.url);
  config.current = loadConfig({
    DATABASE_URL: proxy.url,
    APP_URL: "https://bi.example.test",
    AUTH_SECRET: "a".repeat(32),
    TICK_SECRET: "b".repeat(32),
    // Llave inventada para las pruebas: los bytes 0 a 31.
    MASTER_KEY: "k1:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
    FILES_DIR: "/var/lib/app/files",
    DATABASE_POOL_MAX: "1",
    DATABASE_CONNECT_TIMEOUT_SECONDS: String(CONNECT_SECONDS),
    DATABASE_QUERY_TIMEOUT_SECONDS: String(QUERY_SECONDS),
    DATABASE_LONG_QUERY_TIMEOUT_SECONDS: String(LONG_SECONDS),
    DATABASE_KEEPALIVE_SECONDS: "7",
  });
});

afterAll(async () => {
  const holder = globalThis as typeof globalThis & { __mixtoDb?: Database };
  if (holder.__mixtoDb) await closeDatabase(holder.__mixtoDb);
  delete holder.__mixtoDb;
  await proxy.close();
  await test.drop();
  clock.restore();
});

/**
 * Lo que no responde, cortado por su plazo: espera a que el pool arme el de la sentencia, comprueba
 * que es el que la regla manda (`wanted`), lo suelta y devuelve cómo terminó. Pedir una conexión
 * arma su propio reloj y lo cancela al obtenerla: ese no cuenta como el de la sentencia.
 */
async function cut(wanted: number, work: Promise<unknown>): Promise<unknown> {
  const outcome = failure(work);
  const statementLimits = [QUERY_MS, LONG_MS];
  const armed = await clock.until(
    (now) => now.includes(wanted) || now.some((ms) => statementLimits.includes(ms)),
  );
  expect(armed).toContain(wanted);
  expect(armed.filter((ms) => statementLimits.includes(ms) && ms !== wanted)).toEqual([]);
  clock.fire(wanted);
  return outcome;
}

function failure(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => {
      throw new Error("expected the work to fail");
    },
    (error: unknown) => error,
  );
}

describe("el pool de la app lleva los plazos de la configuración (ADR 0088)", () => {
  it("pedir una conexión con el pool lleno falla con el plazo de DATABASE_CONNECT_TIMEOUT_SECONDS", async () => {
    const pool = getDb().$client;
    expect(pool.options).toMatchObject({ max: 1, connectionTimeoutMillis: CONNECT_MS });
    const held = await pool.connect();
    try {
      const error = await cut(CONNECT_MS, pool.query("select 1"));
      expect(error).toBeInstanceOf(Error);
      expect(error).toMatchObject({ message: "timeout exceeded when trying to connect" });
    } finally {
      held.release();
    }
  });

  it("lo corto que no responde se corta con DATABASE_QUERY_TIMEOUT_SECONDS", async () => {
    const pool = getDb().$client;
    await pool.query("select 1");
    proxy.stall();
    const error = await cut(QUERY_MS, pool.query("select 1"));
    expect(error).toMatchObject({
      details: { reason: STATEMENT_TIMEOUT_REASON, limitMs: QUERY_MS },
    });
  });

  it("lo largo que no responde se corta con DATABASE_LONG_QUERY_TIMEOUT_SECONDS", async () => {
    const pool = getDb().$client;
    await pool.query("select 1");
    proxy.stall();
    const error = await cut(
      LONG_MS,
      withQueryDeadline("long", () => pool.query("select 1")),
    );
    expect(error).toMatchObject({
      details: { reason: STATEMENT_TIMEOUT_REASON, limitMs: LONG_MS },
    });
  });

  it("cada conexión manda señales de vida con el primer aviso de DATABASE_KEEPALIVE_SECONDS", () => {
    expect(getDb().$client.options).toMatchObject({
      keepAlive: true,
      keepAliveInitialDelayMillis: 7000,
    });
  });
});
