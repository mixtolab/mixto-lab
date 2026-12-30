/**
 * How the Postgres connector is tested with the conformance suite: against a real Postgres (a
 * container in continuous integration), through the real network gateway and with a new database
 * per run.
 *
 *   TEST_DATABASE_URL=postgres://usuario:clave@localhost:5432/postgres \
 *     pnpm conformance packages/connector-postgres/src/testing/harness.ts#postgresHarness
 *
 * The URL must be of an account that can create databases and user accounts. The run creates a
 * database with a random name, loads it with the suite data, creates four accounts with a random
 * password too (one that reads, one that also writes, one that writes only on the last table and
 * one without permissions) and on finishing deletes everything.
 */
import { randomBytes } from "node:crypto";
import type {
  ConformanceFixture,
  ConformanceHarness,
  ConformanceSource,
  FixtureTable,
  FixtureTableKey,
} from "@mixto/connectors/conformance";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { Client } from "pg";
import { createPostgresConnector } from "../connector";

export const CONFORMANCE_SCHEMA = "conformidad";
/**
 * Which row of `pg_stat_activity` is connector work, for `activeWork()`: a query running on the
 * source database (`$1`), in a client process and with one of the source accounts (`$2`), which are
 * the only ones the connector connects with. The `active` processes that are not the connector's are
 * left out: autovacuum workers (without account), those of a parallel query (with the account of
 * whoever asked it, but they are the same query) and what the test runs with the administrator
 * account, like the query that counts (ADR 0202).
 */
export const CONNECTOR_WORK =
  "datname = $1 and state = 'active' and backend_type = 'client backend' and usename = any($2::text[])";
/** A password the source rejects, long and recognizable. */
const WRONG_PASSWORD = "otra-clave-equivocada-91";
/** A port where nobody answers. */
const NOBODY_PORT = 1;

const COLUMN_TYPES = {
  text: "text",
  integer: "bigint",
  decimal: "numeric",
  float: "double precision",
  boolean: "boolean",
  date: "date",
  datetime: "timestamp",
  time: "time",
  json: "jsonb",
  binary: "bytea",
} as const;

/** The Postgres type of a column. An instant (with `Z`) carries a zone; a clock time, no. */
function pgTypeOf(table: Pick<FixtureTable, "columns" | "rows">, index: number): string {
  const column = table.columns[index];
  if (!column) return "text";
  if (column.type !== "datetime") return COLUMN_TYPES[column.type];
  const sample = table.rows.map((row) => row[index]).find((value) => typeof value === "string");
  return typeof sample === "string" && sample.endsWith("Z") ? "timestamptz" : "timestamp";
}

function paramOf(type: string, value: unknown): unknown {
  if (value === null) return null;
  if (type === "jsonb") return JSON.stringify(value);
  return value;
}

function ident(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

async function createTable(admin: Client, table: Omit<FixtureTable, "key">): Promise<void> {
  const types = table.columns.map((_, index) => pgTypeOf(table, index));
  const columns = table.columns.map((c, i) => `${ident(c.name)} ${types[i]}`).join(", ");
  const name = `${ident(CONFORMANCE_SCHEMA)}.${ident(table.name)}`;
  await admin.query(`create table ${name} (${columns})`);
  const marks = table.columns
    .map((_, i) => (types[i] === "bytea" ? `decode($${i + 1}, 'base64')` : `$${i + 1}`))
    .join(", ");
  for (const row of table.rows) {
    await admin.query(
      `insert into ${name} values (${marks})`,
      row.map((value, i) => paramOf(types[i] ?? "text", value)),
    );
  }
}

function adminSettings(url: string) {
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: parsed.port === "" ? 5432 : Number(parsed.port),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
  };
}

async function startSource(
  fixture: ConformanceFixture,
  urlVariable: string,
): Promise<ConformanceSource> {
  const url = process.env[urlVariable];
  if (!url) {
    throw new Error(
      `${urlVariable} is missing: point it to a Postgres where the suite may create databases and roles`,
    );
  }
  const server = adminSettings(url);
  const suffix = randomBytes(5).toString("hex");
  const database = `mxc_${suffix}`;
  const roles = {
    reader: `mxc_lectora_${suffix}`,
    writer: `mxc_editora_${suffix}`,
    partial: `mxc_parcial_${suffix}`,
    nobody: `mxc_sinpermiso_${suffix}`,
  };
  const password = `mxs-${randomBytes(12).toString("hex")}`;

  const maintenance = new Client({ connectionString: url });
  await maintenance.connect();
  let admin: Client | undefined;
  const cleanup = async () => {
    await admin?.end().catch(() => {});
    admin = undefined;
    await maintenance.query(`drop database if exists ${ident(database)} with (force)`);
    for (const role of Object.values(roles)) {
      await maintenance.query(`drop role if exists ${ident(role)}`);
    }
    await maintenance.end().catch(() => {});
  };
  try {
    await maintenance.query(`create database ${ident(database)}`);
    for (const role of Object.values(roles)) {
      await maintenance.query(`create role ${ident(role)} login password '${password}'`);
    }
    admin = new Client({ ...server, database });
    await admin.connect();
    await admin.query(`create schema ${ident(CONFORMANCE_SCHEMA)}`);
    if (fixture.formulas) await createTable(admin, fixture.formulas);
    for (const table of fixture.tables) await createTable(admin, table);
    const schema = ident(CONFORMANCE_SCHEMA);
    for (const role of [roles.reader, roles.writer, roles.partial]) {
      await admin.query(`grant usage on schema ${schema} to ${ident(role)}`);
      await admin.query(`grant select on all tables in schema ${schema} to ${ident(role)}`);
    }
    await admin.query(
      `grant insert, update, delete on all tables in schema ${schema} to ${ident(roles.writer)}`,
    );
    // It writes only on the last table: whoever looks only at the first does not see it.
    const last = fixture.tables.at(-1);
    if (last) {
      const table = `${schema}.${ident(last.name)}`;
      await admin.query(`grant insert on table ${table} to ${ident(roles.partial)}`);
    }
  } catch (error) {
    await cleanup();
    throw error;
  }
  const watcher = admin;

  const config = {
    host: server.host,
    port: server.port,
    database,
    user: roles.reader,
    password,
    sslMode: "disable",
  } as const;
  const pathOf = (key: FixtureTableKey) => {
    const table = fixture.tables.find((t) => t.key === key);
    return table ? [CONFORMANCE_SCHEMA, table.name] : undefined;
  };
  return {
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    config,
    wrongCredential: { ...config, password: WRONG_PASSWORD },
    unreachable: { ...config, port: NOBODY_PORT },
    noReadPermission: { ...config, user: roles.nobody },
    writer: { ...config, user: roles.writer },
    partialWriter: { ...config, user: roles.partial },
    path: pathOf,
    formulasPath: () => [CONFORMANCE_SCHEMA, fixture.formulas?.name ?? ""],
    // A row every tenth of a second: it takes ten seconds to deliver everything.
    slow: { sql: "select i, pg_sleep(0.1) as pausa from generate_series(1, 100) as i" },
    async activeWork() {
      const { rows } = await watcher.query<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity where ${CONNECTOR_WORK}`,
        [database, Object.values(roles)],
      );
      return rows[0]?.n ?? 0;
    },
    stop: cleanup,
  };
}

/**
 * The harness against a real Postgres. By default that of `TEST_DATABASE_URL`; the tests that ask
 * for another server version (17, with `transaction_timeout`) say the variable of its URL.
 */
export function postgresHarness(urlVariable = "TEST_DATABASE_URL"): ConformanceHarness {
  return {
    connector: createPostgresConnector(),
    start: (fixture) => startSource(fixture, urlVariable),
    // A row per tenth of a second: cancelling at 300 ms cuts almost at the start.
    abortWithinMs: 2000,
    checkTimeoutMs: 30_000,
  };
}
