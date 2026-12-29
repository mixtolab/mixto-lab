/**
 * What a query cannot take away with `transaction_timeout`. That setting exists since Postgres 17,
 * so these tests run against a separate Postgres 17 (`TEST_PG17_URL`) and not against that of
 * `TEST_DATABASE_URL`, which is 16: on 16 there would be nothing to check and the tests were
 * skipped without anyone seeing it (ADR 0119). If the run requires `pg17`
 * (`MIXTO_TEST_REQUIRE_SERVICES`) and the variable is missing, the suite fails saying so.
 *
 * The helpers are a minimal copy of those of `postgres.test.ts`, with another server.
 */
import {
  type AnyConnector,
  type ConnectorContext,
  type ConnectorSession,
  type ExecutionLimits,
  type ResultCursor,
  type SourceErrorClass,
  sourceErrorClass,
} from "@mixto/connectors";
import { type ConformanceSource, conformanceFixture } from "@mixto/connectors/conformance";
import { createTestContext } from "@mixto/connectors/testing";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { PG17_TEST_VARIABLES } from "@mixto/connectors/testing/services-env";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { postgresHarness } from "./testing";

const LIMITS: ExecutionLimits = { maxRows: 100, maxBatchRows: 1, timeoutMs: 1500 };
/** What is given extra to the deadline for the machine's load. */
const PLAZO_MS = 1500;
const MARGEN_MS = 3500;

/**
 * Raises `transaction_timeout` to the cap and lowers it to 1 ms. On raising it, the server arms the
 * transaction deadline in almost 25 days; on lowering it, it does not arm it again. With the value
 * at 1, the server takes for granted that that deadline cuts before the others, and no longer arms
 * the statement one or the idle transaction one.
 */
const juggleTransactionTimeout =
  "set_config('transaction_timeout', '2147483647', true), set_config('transaction_timeout', '1', true)";

serviceSuite("pg17", PG17_TEST_VARIABLES, "transaction_timeout (Postgres 17)", () => {
  let connector: AnyConnector;
  let source: ConformanceSource;
  /** Whoever administers the test server: accounts and permissions on the database. */
  let admin: Client;

  beforeAll(async () => {
    const harness = postgresHarness("TEST_PG17_URL");
    connector = harness.connector;
    source = await harness.start(conformanceFixture());
    admin = new Client({ connectionString: process.env.TEST_PG17_URL ?? "" });
    await admin.connect();
    // This suite only holds on a server that has the setting: if it does not, `pg17` points to an
    // earlier version, and that is said instead of passing without testing anything.
    const { rows } = await admin.query(
      "select 1 from pg_catalog.pg_settings where name = 'transaction_timeout'",
    );
    expect(rows, "TEST_PG17_URL tiene que ser un Postgres 17 o posterior").toHaveLength(1);
  }, 60_000);

  afterAll(async () => {
    await admin?.end().catch(() => {});
    await source?.stop();
  });

  const database = () => String(source.config.database);
  const reader = () => String(source.config.user);
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const classOf = (error: unknown): SourceErrorClass | null => sourceErrorClass(error);

  /** Cuts in the server what a test left running when it released its connection. */
  async function stopLeftovers(): Promise<void> {
    await admin.query(
      "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and usename = $2",
      [database(), reader()],
    );
    for (let tries = 0; tries < 100 && (await source.activeWork?.()) !== 0; tries += 1) {
      await pause(20);
    }
  }

  function contextOf(): ConnectorContext {
    const base = createTestContext();
    return { signal: base.signal, log: base.log, network: source.network };
  }

  const open = (): Promise<ConnectorSession> => connector.open(source.config, contextOf());

  async function readAll(cursor: ResultCursor) {
    const rows: unknown[] = [];
    try {
      for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
        rows.push(...batch);
      }
    } finally {
      await cursor.close();
    }
    return rows;
  }

  async function run(session: ConnectorSession, sql: string, limits = LIMITS) {
    const { execute } = session;
    if (!execute) throw new Error("the session has no execute");
    return execute.call(
      session,
      { sql, params: [], limits },
      { signal: new AbortController().signal },
    );
  }

  async function failure(work: Promise<unknown>) {
    try {
      await work;
    } catch (error) {
      return error;
    }
    throw new Error("it was supposed to fail");
  }

  /** What the server says of a process: its state, or `gone` if it no longer exists. */
  async function stateOf(pid: unknown): Promise<string> {
    const { rows } = await admin.query<{ state: string | null }>(
      "select state from pg_stat_activity where pid = $1",
      [pid],
    );
    return rows.length === 0 ? "gone" : (rows[0]?.state ?? "unknown");
  }

  /** Is the query still running, or its transaction open, in the server? */
  const holding = async (pid: unknown) => {
    const state = await stateOf(pid);
    return state === "active" || state.startsWith("idle in transaction");
  };

  /** A query that changes something in its first row and, from the second, stays sleeping. */
  const sleepsAfter = (changes: string) =>
    `select ${changes}, pg_backend_pid() as pid, case when g > 1 then pg_sleep(30) end as pausa
     from generate_series(1, 3) as g`;

  const pidOf = (batch: readonly unknown[] | null): unknown => {
    const row = batch?.[0];
    return Array.isArray(row) ? row.at(-2) : undefined;
  };

  /**
   * The query changes something in its first batch and sleeps in the second: it is cut with the
   * deadline.
   */
  async function expectCutInNextBatch(changes: string): Promise<void> {
    const session = await open();
    try {
      const cursor = await run(session, sleepsAfter(changes));
      const pid = pidOf(await cursor.next());
      expect(typeof pid).toBe("number");
      const started = Date.now();
      expect(classOf(await failure(cursor.next()))).toBe("timeout");
      expect(Date.now() - started).toBeLessThan(PLAZO_MS + MARGEN_MS);
      // The server state, not only the clock: the query no longer runs there, and its transaction
      // was already rolled back, without waiting for whoever reads to close.
      expect(await stateOf(pid)).toBe("idle");
      await cursor.close();
      expect(await readAll(await run(session, "select 1 as uno"))).toEqual([[1]]);
    } finally {
      await session.close();
      await stopLeftovers();
    }
  }

  /**
   * The query changes something in each row and whoever reads keeps two batches and does not come
   * back: the server has to close the transaction with the deadline.
   */
  async function expectClosedWhenNobodyReads(changes: string): Promise<void> {
    const session = await open();
    try {
      const cursor = await run(
        session,
        `select ${changes}, pg_backend_pid() as pid, g from generate_series(1, 5) as g`,
      );
      const pid = pidOf(await cursor.next());
      expect(await cursor.next()).toHaveLength(1);
      expect(await holding(pid)).toBe(true);
      await expect
        .poll(() => holding(pid), { timeout: PLAZO_MS + MARGEN_MS, interval: 100 })
        .toBe(false);
      await cursor.close();
    } finally {
      await session.close();
      await stopLeftovers();
    }
  }

  it("una consulta que juega con transaction_timeout se corta igual en la tanda siguiente", async () => {
    await expectCutInNextBatch(juggleTransactionTimeout);
  }, 40_000);

  it("un resultado que nadie termina de leer se cierra aunque la consulta juegue con transaction_timeout", async () => {
    await expectClosedWhenNobodyReads(juggleTransactionTimeout);
  }, 40_000);

  it("el plazo de transacción que puso quien administra la fuente sigue valiendo: la sesión no lo alarga", async () => {
    await admin.query(`alter role "${reader()}" set transaction_timeout = '700ms'`);
    const session = await open();
    try {
      // Before the query runs, the session already disarmed that deadline in the server: that way
      // it does not compete with its own, which expires almost at the same time and does not cut
      // the connection.
      const inside = await run(session, "select pg_catalog.current_setting('transaction_timeout')");
      expect(await readAll(inside)).toEqual([["0"]]);
      const started = Date.now();
      const error = await failure(
        run(session, sleepsAfter("1"), { ...LIMITS, timeoutMs: 10_000 }).then(readAll),
      );
      expect(classOf(error)).toBe("timeout");
      // The source's deadline cut it, not the session's ten seconds.
      expect(Date.now() - started).toBeLessThan(MARGEN_MS);
      // It was a deadline and not the connection: the session keeps working.
      expect(await readAll(await run(session, "select 1 as uno"))).toEqual([[1]]);
    } finally {
      await admin.query(`alter role "${reader()}" reset transaction_timeout`);
      await session.close();
      await stopLeftovers();
    }
  }, 40_000);
});
