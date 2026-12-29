/**
 * The app opens its pool with the deadlines of its configuration (ADR 0088): what the environment
 * variables say is what cuts the pool. Without this, the app could go back to a pool without
 * deadlines with all the pool tests green, because those open theirs by hand.
 *
 * The configuration comes from `loadConfig` with text variables, as on starting. The database goes
 * through the intermediary that stops responding (`startStallingProxy`).
 *
 * No healthy operation runs against a deadline a clock can reach (point 3, ADR 0115): the
 * configuration deadlines are the longest it admits (minutes and hours), and the clocks the pool
 * builds with them do not run (`controlDeadlines`). The healthy (opening the connection,
 * `select 1`) is never cut, however busy the machine. What the intermediary jammed is only ended by
 * its deadline: the test sees it set, and says with which variable it was set.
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

/** The most each variable admits (`config.ts`): in seconds, and its equivalent in milliseconds. */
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
    // Key made up for the tests: bytes 0 to 31.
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
 * What does not respond, cut by its deadline: waits for the pool to set the statement one, checks
 * it is the one the rule commands (`wanted`), releases it and returns how it ended. Asking for a
 * connection sets its own clock and cancels it on getting it: that one does not count as the
 * statement's.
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
