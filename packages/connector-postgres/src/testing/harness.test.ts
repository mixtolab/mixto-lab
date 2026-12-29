/**
 * What the Postgres harness's `activeWork()` counts, against a real server. The suite and the
 * connector tests use it to know whether cancelling released the work in the server, so it has to
 * count what the connector runs and nothing else. In the test database there are other `active`
 * processes: the server's (autovacuum, the workers of a parallel query) and those of the account
 * that administers the test.
 *
 * Autovacuum is not forced here: when it visits a database is decided by its launcher, and with the
 * whole suite there are tens of databases waiting for a few workers. The server process the test
 * controls is a parallel query worker, which `debug_parallel_query` starts whenever there is a free
 * one. That the filter leaves out a row with the shape of autovacuum is checked by
 * `harness-filter.test.ts`, without waiting for anyone.
 */

import { type ConformanceSource, conformanceFixture } from "@mixto/connectors/conformance";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { postgresHarness } from "./harness";

let source: ConformanceSource;
/** Whoever administers the test server, on the `postgres` database: looks and cuts processes. */
let admin: Client;
/** Clients each test opened, to close them at the end even if it fails. */
const opened: Client[] = [];
/** The server processes each test left running, to cut them at the end. */
const running: number[] = [];

const database = () => String(source.config.database);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  source = await postgresHarness().start(conformanceFixture());
  admin = new Client({ connectionString: process.env.TEST_DATABASE_URL ?? "" });
  await admin.connect();
}, 60_000);

afterEach(async () => {
  await admin.query("select pg_terminate_backend(pid) from unnest($1::int4[]) as pid", [
    running.splice(0),
  ]);
  for (const client of opened.splice(0)) await client.end().catch(() => {});
});

afterAll(async () => {
  await admin?.end().catch(() => {});
  await source?.stop();
});

/**
 * Waits until the database has an `active` process that satisfies `where` and gives its pid. The
 * wait is only what a query the test just sent takes to start.
 */
async function waitForActive(where: string, params: unknown[]): Promise<number> {
  for (let tries = 0; tries < 100; tries += 1) {
    const { rows } = await admin.query<{ pid: number }>(
      `select pid from pg_stat_activity where datname = $1 and state = 'active' and ${where}`,
      [database(), ...params],
    );
    const pid = rows[0]?.pid;
    if (pid !== undefined) {
      running.push(pid);
      return pid;
    }
    await pause(50);
  }
  throw new Error(`nothing active in ${database()} matched ${where}`);
}

/**
 * Opens a connection to the test database with the `user` account (of the source or the administrator).
 */
async function connect(user: string, password: string): Promise<Client> {
  const client = new Client({
    host: String(source.config.host),
    port: Number(source.config.port),
    database: database(),
    user,
    password,
  });
  opened.push(client);
  // On cutting it, the client reports the connection error: it is expected.
  client.on("error", () => {});
  await client.connect();
  return client;
}

/** Leaves a long pause running with the source's `user` account; gives the pid of its process. */
async function sleeper(user: string): Promise<number> {
  const client = await connect(user, String(source.config.password));
  client.query("select pg_sleep(30)").catch(() => {});
  return waitForActive("usename = $2 and wait_event = 'PgSleep'", [user]);
}

describe("activeWork() del arnés de Postgres", () => {
  it("cuenta una consulta de la cuenta lectora que corre", async () => {
    await sleeper(String(source.config.user));
    expect(await source.activeWork?.()).toBe(1);
  });

  it("cuenta también las consultas de las otras cuentas de la fuente", async () => {
    await sleeper(String(source.writer?.user));
    await sleeper(String(source.partialWriter?.user));
    expect(await source.activeWork?.()).toBe(2);
  });

  it("no cuenta el trabajador del servidor de una consulta en paralelo: es la misma consulta", async () => {
    const reader = String(source.config.user);
    const client = await connect(reader, String(source.config.password));
    // With this the server runs the query in a separate worker, if there is a free one.
    await client.query("set debug_parallel_query = on");
    client.query("select pg_sleep(30)").catch(() => {});
    await waitForActive("backend_type = 'client backend' and usename = $2", [reader]);
    const worker = await waitForActive("backend_type = 'parallel worker' and usename = $2", [
      reader,
    ]);
    const counted = await source.activeWork?.();
    // The worker was still running after counting: the count had it in front.
    const { rows } = await admin.query("select 1 from pg_stat_activity where pid = $1", [worker]);
    expect(rows).toHaveLength(1);
    expect(counted).toBe(1);
  });

  it("no cuenta lo que corre la cuenta que administra la prueba", async () => {
    const url = new URL(process.env.TEST_DATABASE_URL ?? "");
    const owner = await connect(decodeURIComponent(url.username), decodeURIComponent(url.password));
    owner.query("select pg_sleep(30)").catch(() => {});
    await waitForActive("usename = $2 and wait_event = 'PgSleep'", [
      decodeURIComponent(url.username),
    ]);
    await sleeper(String(source.config.user));
    expect(await source.activeWork?.()).toBe(1);
  });
});
