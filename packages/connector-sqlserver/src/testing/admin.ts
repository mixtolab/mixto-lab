/**
 * La cuenta que administra el SQL Server de prueba, para crear bases, cuentas y datos. La usan las
 * pruebas de este conector.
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

/** La cuenta que administra, leída de la variable con su URL (`sqlserver://sa:clave@equipo:1433`). */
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
  // El contenedor de prueba trae un certificado propio: se cifra sin verificar.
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
 * Corre una sentencia de quien administra. Los valores van como parámetros `@p0`, `@p1`, …: texto,
 * o bytes para los binarios.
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
      // Al controlador hay que decirle el largo de unos bytes vacíos: declararía `varbinary(0)`,
      // que el servidor rechaza.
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
