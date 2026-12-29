/**
 * How the connector is tested with the conformance suite: against a real MySQL and MariaDB
 * (containers in continuous integration), through the real network gateway and with a new database
 * per run.
 *
 *   TEST_MYSQL_URL=mysql://root:clave@localhost:3306 \
 *     pnpm conformance packages/connector-mysql/src/testing/harness.ts#mysqlHarness
 *
 * The URL must be of an account that can create databases and user accounts. The run creates a
 * database with a random name, loads it with the suite data, creates four accounts with a random
 * password too (one that reads, one that also writes, one that writes only on the last table and
 * one that cannot read any) and on finishing deletes everything.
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
import mysql, { type Connection } from "mysql2/promise";
import { createMariadbConnector, createMysqlConnector } from "../connector";
import type { SslMode } from "../manifest";

/** A password the source rejects, long and recognizable. */
const WRONG_PASSWORD = "otra-clave-equivocada-91";
/** A port where nobody answers. */
const NOBODY_PORT = 1;

export interface AdminServer {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
}

/** The account that administers, read from the variable with its URL. */
export function adminServer(urlVariable: string): AdminServer {
  const url = process.env[urlVariable];
  if (!url) {
    throw new Error(
      `${urlVariable} is missing: point it to a server where the suite may create databases and users`,
    );
  }
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: parsed.port === "" ? 3306 : Number(parsed.port),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
  };
}

export function connectAdmin(server: AdminServer): Promise<Connection> {
  return mysql.createConnection({
    ...server,
    charset: "utf8mb4",
    allowPublicKeyRetrieval: true,
  });
}

export function ident(name: string): string {
  return `\`${name.replaceAll("`", "``")}\``;
}

const COLUMN_TYPES = {
  text: "VARCHAR(2000)",
  integer: "BIGINT",
  decimal: "DECIMAL(40, 9)",
  float: "DOUBLE",
  boolean: "BIT(1)",
  date: "DATE",
  datetime: "DATETIME(6)",
  time: "TIME(6)",
  json: "JSON",
  binary: "VARBINARY(100)",
} as const;

/** The type of a column. An instant (with `Z`) is `TIMESTAMP`; a clock time, `DATETIME`. */
function sqlTypeOf(table: Omit<FixtureTable, "key">, index: number): string {
  const column = table.columns[index];
  if (!column) return "TEXT";
  const sample = table.rows.map((row) => row[index]).find((value) => typeof value === "string");
  if (column.type === "datetime" && typeof sample === "string" && sample.endsWith("Z")) {
    return "TIMESTAMP(6) NULL";
  }
  return COLUMN_TYPES[column.type];
}

function columnValue(type: string, value: unknown): string | number | boolean | Buffer | null {
  if (value === null) return null;
  if (type === "JSON") return JSON.stringify(value);
  if (type.startsWith("VARBINARY")) return Buffer.from(String(value), "base64");
  if (type.startsWith("TIMESTAMP")) return String(value).replace("T", " ").replace("Z", "");
  return value as string | number | boolean;
}

async function createTable(admin: Connection, table: Omit<FixtureTable, "key">): Promise<void> {
  const types = table.columns.map((_, index) => sqlTypeOf(table, index));
  const columns = table.columns.map((c, i) => `${ident(c.name)} ${types[i]}`).join(", ");
  await admin.query(`CREATE TABLE ${ident(table.name)} (${columns}) ENGINE = InnoDB`);
  const marks = table.columns.map(() => "?").join(", ");
  for (const row of table.rows) {
    await admin.execute(
      `INSERT INTO ${ident(table.name)} VALUES (${marks})`,
      row.map((value, i) => columnValue(types[i] ?? "TEXT", value)),
    );
  }
}

async function startSource(
  fixture: ConformanceFixture,
  urlVariable: string,
  sslMode: SslMode,
): Promise<ConformanceSource> {
  const server = adminServer(urlVariable);
  const suffix = randomBytes(5).toString("hex");
  const database = `mxc_${suffix}`;
  const users = {
    reader: `mxc_lee_${suffix}`,
    writer: `mxc_edita_${suffix}`,
    partial: `mxc_parcial_${suffix}`,
    nobody: `mxc_nada_${suffix}`,
  };
  const password = `mxs-${randomBytes(12).toString("hex")}`;

  const admin = await connectAdmin(server);
  const cleanup = async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${ident(database)}`);
    for (const user of Object.values(users)) await admin.query(`DROP USER IF EXISTS '${user}'@'%'`);
    await admin.end().catch(() => {});
  };
  try {
    const [[found]] = await admin.query<mysql.RowDataPacket[]>("SELECT VERSION() AS version");
    // Compare texts byte by byte: without upper and lower case being equal or trailing spaces that
    // do not count.
    const collation = /mariadb/i.test(String(found?.version))
      ? "utf8mb4_nopad_bin"
      : "utf8mb4_0900_bin";
    await admin.query(
      `CREATE DATABASE ${ident(database)} CHARACTER SET utf8mb4 COLLATE ${collation}`,
    );
    for (const user of Object.values(users)) {
      await admin.query(`CREATE USER '${user}'@'%' IDENTIFIED BY '${password}'`);
    }
    await admin.query(`USE ${ident(database)}`);
    // The instants of the data are in UTC.
    await admin.query("SET time_zone = '+00:00'");
    for (const table of fixture.tables) await createTable(admin, table);
    if (fixture.formulas) await createTable(admin, fixture.formulas);
    const all = `${ident(database)}.*`;
    await admin.query(`GRANT SELECT ON ${all} TO '${users.reader}'@'%'`);
    await admin.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${all} TO '${users.writer}'@'%'`);
    await admin.query(`GRANT SELECT ON ${all} TO '${users.partial}'@'%'`);
    // It writes only on the last table: whoever looks only at the first does not see it.
    const last = fixture.tables.at(-1);
    if (last) {
      const table = `${ident(database)}.${ident(last.name)}`;
      await admin.query(`GRANT INSERT ON ${table} TO '${users.partial}'@'%'`);
    }
    // It signs in to the database and sees there are tables, but cannot read any.
    await admin.query(`GRANT SHOW VIEW ON ${all} TO '${users.nobody}'@'%'`);
  } catch (error) {
    await cleanup();
    throw error;
  }

  const config = {
    host: server.host,
    port: server.port,
    database,
    user: users.reader,
    password,
    sslMode,
  } as const;
  const pathOf = (key: FixtureTableKey) => {
    const table = fixture.tables.find((t) => t.key === key);
    return table ? [database, table.name] : undefined;
  };
  return {
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    config,
    wrongCredential: { ...config, password: WRONG_PASSWORD },
    unreachable: { ...config, port: NOBODY_PORT },
    noReadPermission: { ...config, user: users.nobody },
    writer: { ...config, user: users.writer },
    partialWriter: { ...config, user: users.partial },
    path: pathOf,
    formulasPath: () => [database, fixture.formulas?.name ?? ""],
    // A row every 50 ms: it takes more than ten seconds to deliver everything.
    slow: { sql: `SELECT id, SLEEP(0.05) AS pausa FROM ${ident("largo")}` },
    async activeWork() {
      const [rows] = await admin.query<mysql.RowDataPacket[]>(
        "SELECT COUNT(*) AS n FROM information_schema.processlist WHERE db = ? AND user IN (?) AND command <> 'Sleep'",
        [database, Object.values(users)],
      );
      return Number(rows[0]?.n ?? 0);
    },
    stop: cleanup,
  };
}

function harnessFor(
  connector: ConformanceHarness["connector"],
  urlVariable: string,
  sslMode: SslMode,
): ConformanceHarness {
  return {
    connector,
    start: (fixture) => startSource(fixture, urlVariable, sslMode),
    // `TIME` arrives as text: it is a duration of up to ±838 hours.
    unsupportedTypes: ["time"],
    // What fits in a `TIMESTAMP`.
    instantRange: ["1970-01-01T00:00:01Z", "2038-01-19T03:14:07Z"],
    abortWithinMs: 2000,
    checkTimeoutMs: 30_000,
  };
}

/** Against a real MySQL (`TEST_MYSQL_URL`), with encrypted traffic. */
export function mysqlHarness(): ConformanceHarness {
  return harnessFor(createMysqlConnector(), "TEST_MYSQL_URL", "require");
}

/** Against a real MariaDB (`TEST_MARIADB_URL`), without encryption. */
export function mariadbHarness(): ConformanceHarness {
  return harnessFor(createMariadbConnector(), "TEST_MARIADB_URL", "disable");
}
