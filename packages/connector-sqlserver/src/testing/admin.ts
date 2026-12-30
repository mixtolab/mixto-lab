/**
 * The account that administers the test SQL Server, to create databases, accounts and data. The
 * tests of this connector use it.
 */
import type { ConnectorContext } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { type Connection, Request, TYPES } from "@mixto/source-kit/tds";
import { connectDriver, type SqlServerSettings } from "../connection";

export interface AdminServer {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
}

/**
 * The account that administers, read from the variable with its URL
 * (`sqlserver://sa:clave@equipo:1433`).
 */
export function adminServer(urlVariable: string): AdminServer {
  const url = process.env[urlVariable];
  if (!url) {
    throw new Error(
      `${urlVariable} is missing: point it to a server where the suite may create databases and logins`,
    );
  }
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: parsed.port === "" ? 1433 : Number(parsed.port),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
  };
}

export function testContext(signal: AbortSignal = new AbortController().signal): ConnectorContext {
  const quiet = () => {};
  return {
    signal,
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    log: { debug: quiet, info: quiet, warn: quiet, error: quiet },
  };
}

export function connectAdmin(server: AdminServer, database = "master"): Promise<Connection> {
  // The test container brings a certificate of its own: it is encrypted without verifying.
  const settings: SqlServerSettings = {
    ...server,
    database,
    sslMode: "require",
    allowLinkedServers: false,
  };
  return connectDriver(settings, testContext(), new AbortController().signal);
}

export function ident(name: string): string {
  return `[${name.replaceAll("]", "]]")}]`;
}

/**
 * Runs a statement of whoever administers. The values go as parameters `@p0`, `@p1`, …: text, or
 * bytes for the binaries.
 */
export function run(
  connection: Connection,
  sql: string,
  values: readonly (string | Buffer | null)[] = [],
): Promise<unknown[][]> {
  return new Promise((resolve, reject) => {
    const rows: unknown[][] = [];
    const request = new Request(sql, (error) => {
      if (error) reject(error);
      else resolve(rows);
    });
    request.on("row", (columns: readonly { value: unknown }[]) => {
      rows.push(columns.map((column) => column.value));
    });
    values.forEach((value, index) => {
      // The driver has to be told the length of empty bytes: it would declare `varbinary(0)`, which
      // the server rejects.
      if (Buffer.isBuffer(value)) {
        const options = { length: Math.max(1, value.length) };
        request.addParameter(`p${index}`, TYPES.VarBinary, value, options);
      } else {
        request.addParameter(`p${index}`, TYPES.NVarChar, value);
      }
    });
    connection.execSql(request);
  });
}
