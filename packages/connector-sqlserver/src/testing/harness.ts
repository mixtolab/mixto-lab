/**
 * How the connector is tested with the conformance suite: against a real SQL Server, through the
 * real network gateway and with a new database per run.
 *
 *   TEST_SQLSERVER_URL=sqlserver://sa:clave@localhost:1433 \
 *     pnpm conformance packages/connector-sqlserver/src/testing/harness.ts#sqlServerHarness
 *
 * The URL must be of an account that can create databases and logins. The run creates a database
 * with a random name, loads it with the suite data, creates four accounts with a random password
 * too (one that reads, one that also writes, one that writes only on the last table and one that
 * cannot read any) and on finishing deletes everything.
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
import type { Connection } from "@mixto/source-kit/tds";
import { dispose } from "../connection";
import { createSqlServerConnector } from "../connector";
import { adminServer, connectAdmin, ident, run } from "./admin";

/** A password the source rejects, long and recognizable. */
const WRONG_PASSWORD = "Otra-clave-equivocada-91";
/** A port where nobody answers. */
const NOBODY_PORT = 1;

const COLUMN_TYPES = {
  text: "nvarchar(2000)",
  integer: "bigint",
  decimal: "decimal(38, 9)",
  float: "float",
  boolean: "bit",
  date: "date",
  datetime: "datetime2(7)",
  time: "time(7)",
  json: "nvarchar(max)",
  binary: "varbinary(100)",
} as const;

/** The type of a column. An instant (with `Z`) is `datetimeoffset`; a time, `datetime2`. */
function sqlTypeOf(table: Omit<FixtureTable, "key">, index: number): string {
  const column = table.columns[index];
  if (!column) return "nvarchar(2000)";
  const sample = table.rows.map((row) => row[index]).find((value) => typeof value === "string");
  if (column.type === "datetime" && typeof sample === "string" && sample.endsWith("Z")) {
    return "datetimeoffset(7)";
  }
  return COLUMN_TYPES[column.type];
}

function columnValue(type: string, value: unknown): string | Buffer | null {
  if (value === null) return null;
  if (type.startsWith("varbinary")) return Buffer.from(String(value), "base64");
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

async function createTable(admin: Connection, table: Omit<FixtureTable, "key">): Promise<void> {
  const types = table.columns.map((_, index) => sqlTypeOf(table, index));
  const columns = table.columns.map((c, i) => `${ident(c.name)} ${types[i]}`).join(", ");
  await run(admin, `CREATE TABLE ${ident(table.name)} (${columns})`);
  const marks = types.map((type, index) => `CAST(@p${index} AS ${type})`).join(", ");
  for (const row of table.rows) {
    await run(
      admin,
      `INSERT INTO ${ident(table.name)} VALUES (${marks})`,
      row.map((value, i) => columnValue(types[i] ?? "nvarchar(2000)", value)),
    );
  }
}

async function startSource(fixture: ConformanceFixture): Promise<ConformanceSource> {
  const server = adminServer("TEST_SQLSERVER_URL");
  const suffix = randomBytes(5).toString("hex");
  const database = `mxc_${suffix}`;
  const users = {
    reader: `mxc_lee_${suffix}`,
    writer: `mxc_edita_${suffix}`,
    partial: `mxc_parcial_${suffix}`,
    nobody: `mxc_nada_${suffix}`,
  };
  // Meets the server's password policy (upper case, lower case, number and sign).
  const password = `Mxs-${randomBytes(12).toString("hex")}`;

  const admin = await connectAdmin(server);
  let inside: Connection | undefined;
  const cleanup = async () => {
    if (inside) dispose(inside);
    await run(
      admin,
      `IF DB_ID(N'${database}') IS NOT NULL BEGIN
         ALTER DATABASE ${ident(database)} SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
         DROP DATABASE ${ident(database)};
       END`,
    );
    for (const user of Object.values(users)) {
      await run(admin, `IF SUSER_ID(N'${user}') IS NOT NULL DROP LOGIN ${ident(user)}`);
    }
    dispose(admin);
  };
  try {
    // Compare texts byte by byte: without upper and lower case or accents being equal. In UTF-8, a
    // text written without `N` keeps all its letters: the suite tests how one escapes, not the
    // database's code page. Databases with another page are tested apart (`mssql.test.ts`).
    await run(admin, `CREATE DATABASE ${ident(database)} COLLATE Latin1_General_100_BIN2_UTF8`);
    for (const user of Object.values(users)) {
      await run(admin, `CREATE LOGIN ${ident(user)} WITH PASSWORD = N'${password}'`);
    }
    const db = await connectAdmin(server, database);
    inside = db;
    for (const table of fixture.tables) await createTable(db, table);
    if (fixture.formulas) await createTable(db, fixture.formulas);
    for (const user of Object.values(users)) {
      await run(db, `CREATE USER ${ident(user)} FOR LOGIN ${ident(user)}`);
    }
    for (const user of [users.reader, users.writer, users.partial]) {
      await run(db, `ALTER ROLE db_datareader ADD MEMBER ${ident(user)}`);
    }
    await run(db, `ALTER ROLE db_datawriter ADD MEMBER ${ident(users.writer)}`);
    // It writes only on the last table: whoever looks only at the first does not see it.
    const last = fixture.tables.at(-1);
    if (last) await run(db, `GRANT INSERT ON ${ident(last.name)} TO ${ident(users.partial)}`);
    // It sees there are tables, but cannot read any.
    await run(db, `GRANT VIEW DEFINITION TO ${ident(users.nobody)}`);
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
    // The test container brings a certificate of its own.
    sslMode: "require",
    // The test server is everybody's, and `mssql.test.ts` creates a link on it while it runs.
    allowLinkedServers: true,
  } as const;
  const pathOf = (key: FixtureTableKey) => {
    const table = fixture.tables.find((t) => t.key === key);
    return table ? ["dbo", table.name] : undefined;
  };
  const long = ident(pathOf("long")?.[1] ?? "largo");
  return {
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    config,
    wrongCredential: { ...config, password: WRONG_PASSWORD },
    unreachable: { ...config, port: NOBODY_PORT },
    noReadPermission: { ...config, user: users.nobody },
    writer: { ...config, user: users.writer },
    partialWriter: { ...config, user: users.partial },
    path: pathOf,
    formulasPath: () => ["dbo", fixture.formulas?.name ?? ""],
    // The server does the waiting: there is no machine that delivers a row before the cut. Without
    // it the rows come out so fast that the row cap is reached before cancelling. The cut
    // mid-delivery is tested by `mssql.test.ts`.
    slow: { sql: `WAITFOR DELAY '00:00:30' SELECT id FROM ${long}` },
    async activeWork() {
      const names = Object.values(users)
        .map((user) => `N'${user}'`)
        .join(", ");
      const [row] = await run(
        admin,
        `SELECT COUNT(*) FROM sys.dm_exec_requests r
         JOIN sys.dm_exec_sessions s ON s.session_id = r.session_id
         WHERE s.login_name IN (${names})`,
      );
      return Number(row?.[0] ?? 0);
    },
    stop: cleanup,
  };
}

/** Against a real SQL Server (`TEST_SQLSERVER_URL`), with encrypted traffic. */
export function sqlServerHarness(): ConformanceHarness {
  return {
    connector: createSqlServerConnector(),
    start: startSource,
    // This version of the source has no JSON type: it arrives as text.
    unsupportedTypes: ["json"],
    abortWithinMs: 2000,
    checkTimeoutMs: 30_000,
  };
}
