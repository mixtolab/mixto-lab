/**
 * Opening a connection to MySQL or MariaDB through the context's network gateway, and cutting what
 * runs.
 *
 * The connector never resolves names or opens sockets on its own: it asks for the destination from
 * `context.network.endpoint` and the library connects to that address, already checked. The
 * certificate is checked against what the person wrote (`endpoint.serverName`), never against the
 * address.
 */
import { X509Certificate } from "node:crypto";
import {
  type ConnectorContext,
  type FieldValues,
  type NetworkEndpoint,
  SourceError,
} from "@mixto/connectors";
import mysql, { type Connection } from "mysql2";
import { lostConnection, serverErrorOf, toSourceError } from "./errors";
import type { SslMode } from "./manifest";

/** The connection data, already validated against the manifest. */
export interface MysqlSettings {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly sslMode: SslMode;
}

export function settingsOf(config: FieldValues): MysqlSettings {
  const text = (key: string): string => {
    const value = config[key];
    return typeof value === "string" ? value : "";
  };
  const port = config.port;
  const mode = config.sslMode;
  return {
    host: text("host"),
    port: typeof port === "number" ? port : 3306,
    database: text("database"),
    user: text("user"),
    password: text("password"),
    sslMode: mode === "require" || mode === "disable" ? mode : "verify-full",
  };
}

/** How long is waited for the server to answer on connecting. */
export const CONNECT_TIMEOUT_MS = 15_000;

/** Like `AbortSignal.any`, but to wait for a promise: it stops being awaited on cancelling. */
export async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([aborted, work]);
  } finally {
    signal.removeEventListener("abort", onAbort);
    // If it stopped being awaited, what happens later with `work` no longer matters to anyone.
    work.catch(() => {});
  }
}

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

/** Is the certificate for `serverName`? Returns why not, or `undefined` if it is. */
export function identityProblem(certificate: unknown, serverName: string): Error | undefined {
  const raw: unknown =
    certificate !== null && typeof certificate === "object"
      ? Reflect.get(certificate, "raw")
      : undefined;
  if (raw instanceof Uint8Array) {
    const parsed = new X509Certificate(raw);
    const matches = isIpLiteral(serverName)
      ? parsed.checkIP(serverName)
      : parsed.checkHost(serverName, { partialWildcards: false });
    if (matches !== undefined) return undefined;
  }
  return new Error("The certificate of the server is not for the name of the server");
}

/**
 * Makes the library check the certificate name against `serverName` before sending the credential,
 * and announce that name to the server (SNI).
 *
 * The library takes the name from `config.host`, which here is the address the network gateway
 * checked: without this it would compare the certificate with `localhost`. The hook is on
 * `startTLS`, which runs between encryption and authentication. If a version of the library stopped
 * calling it, the connection fails (`checked`): it never passes without checking. Covered by
 * `mysql.tls.test.ts`.
 */
function pinIdentity(connection: Connection, serverName: string): () => boolean {
  let checked = false;
  const startTls: unknown = Reflect.get(connection, "startTLS");
  if (typeof startTls !== "function") return () => checked;
  Reflect.set(connection, "startTLS", (onSecure: (error?: unknown) => void) => {
    Reflect.apply(startTls, connection, [
      (error?: unknown) => {
        if (error) return onSecure(error);
        const socket: unknown = Reflect.get(connection, "stream");
        const getCertificate: unknown =
          socket !== null && typeof socket === "object"
            ? Reflect.get(socket, "getPeerCertificate")
            : undefined;
        const certificate: unknown =
          typeof getCertificate === "function" ? Reflect.apply(getCertificate, socket, []) : null;
        const problem = identityProblem(certificate, serverName);
        if (problem) return onSecure(problem);
        checked = true;
        onSecure();
      },
    ]);
  });
  return () => checked;
}

/** Closes without waiting and without failing: for what is no longer good. */
export function dispose(connection: Connection): void {
  try {
    connection.destroy();
  } catch {
    // It was already closed.
  }
}

function sslOf(mode: Exclude<SslMode, "disable">) {
  return {
    rejectUnauthorized: mode === "verify-full",
    // The name is checked by `pinIdentity`: the library would do it against the address.
    verifyIdentity: false,
    minVersion: "TLSv1.2",
  };
}

/** Connects to the address the network gateway checked. Each failure comes out as a source error. */
export async function connectDriver(
  settings: MysqlSettings,
  endpoint: NetworkEndpoint,
  signal: AbortSignal,
): Promise<Connection> {
  signal.throwIfAborted();
  const connection = mysql.createConnection({
    host: endpoint.host,
    port: endpoint.port,
    database: settings.database,
    user: settings.user,
    password: settings.password,
    charset: "utf8mb4",
    timezone: "Z",
    // Dates, times, large integers and decimals arrive as text, and rows as lists.
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    jsonStrings: true,
    rowsAsArray: true,
    typeCast: (field, next) =>
      field.type === "GEOMETRY" || field.type === "VECTOR" ? field.buffer() : next(),
    // Without generating code from what the server says (column names).
    disableEval: true,
    // One statement per request, and the server can never ask this machine for a file.
    multipleStatements: false,
    flags: ["-LOCAL_FILES"],
    ...(settings.sslMode === "disable" ? {} : { ssl: sslOf(settings.sslMode) }),
    // Without encryption, MySQL 8 asks to encrypt the password with its public key, which travels
    // unencrypted. Whoever chooses not to encrypt already exposes it to whoever is on the network
    // (see the field's help).
    allowPublicKeyRetrieval: settings.sslMode === "disable",
    connectTimeout: CONNECT_TIMEOUT_MS,
    connectAttributes: { program_name: "mixto" },
  });
  // An idle connection the server cuts must not bring down the process: it is noticed on using it.
  connection.on("error", () => {});
  const checked =
    settings.sslMode === "verify-full" ? pinIdentity(connection, endpoint.serverName) : () => true;
  // The address was already used to open the socket; from here on `host` is only the name announced
  // on encrypting.
  const config: unknown = Reflect.get(connection, "config");
  if (
    settings.sslMode !== "disable" &&
    !isIpLiteral(endpoint.serverName) &&
    config !== null &&
    typeof config === "object"
  ) {
    Reflect.set(config, "host", endpoint.serverName);
  }
  const connected = new Promise<void>((resolve, reject) => {
    connection.connect((error) => (error ? reject(error) : resolve()));
  });
  try {
    await untilAborted(connected, signal);
    if (!checked()) throw new Error("The certificate of the server was not checked");
  } catch (error) {
    dispose(connection);
    if (signal.aborted) throw error;
    throw toSourceError(error);
  }
  return connection;
}

/** A query of the connector's own (never text from a person), with rows as lists. */
export function ownQuery(
  connection: Connection,
  sql: string,
  values: readonly (string | number)[] = [],
): Promise<unknown[][]> {
  return new Promise((resolve, reject) => {
    connection.query(sql, [...values], (error, rows) => {
      if (error) reject(error);
      else resolve(Array.isArray(rows) ? (rows as unknown[][]) : []);
    });
  });
}

/** Like `ownQuery`, with the values apart: the server joins them, not the library. */
export function ownExecute(
  connection: Connection,
  sql: string,
  values: readonly string[],
): Promise<unknown[][]> {
  return new Promise((resolve, reject) => {
    connection.execute(sql, [...values], (error, rows) => {
      if (error) reject(error);
      else resolve(Array.isArray(rows) ? (rows as unknown[][]) : []);
    });
  });
}

/** How long is waited, in total, for the server to receive the cut request. */
export const CANCEL_TIMEOUT_MS = 5000;

/**
 * What happened with a cut request: the server applied it (`killed`), it surely did not apply it
 * because it did not go out or it rejected it (`not_applied`), or it went out and it is not known
 * (`unknown`), and then it could still fall on what the connection does afterwards.
 */
export type KillOutcome = "killed" | "not_applied" | "unknown";

/**
 * Asks the server to cut what a connection is doing, from another connection. `query` cuts only the
 * query and leaves the connection; `connection` closes the whole connection. The other connection
 * may not open (a cap of connections per user, the server full).
 */
export async function killRemote(
  settings: MysqlSettings,
  endpoint: NetworkEndpoint,
  connectionId: number,
  what: "query" | "connection",
): Promise<KillOutcome> {
  if (!Number.isSafeInteger(connectionId) || connectionId <= 0) return "not_applied";
  const signal = AbortSignal.timeout(CANCEL_TIMEOUT_MS);
  let other: Connection | undefined;
  let sent = false;
  try {
    other = await connectDriver(settings, endpoint, signal);
    const kill = `KILL ${what === "query" ? "QUERY" : "CONNECTION"} ${connectionId}`;
    sent = true;
    await untilAborted(ownQuery(other, kill), signal);
    return "killed";
  } catch (error) {
    return !sent || serverErrorOf(error) !== undefined ? "not_applied" : "unknown";
  } finally {
    if (other) dispose(other);
  }
}

/** Asks the network gateway for the server address. */
export async function resolveEndpoint(
  settings: MysqlSettings,
  context: ConnectorContext,
): Promise<NetworkEndpoint> {
  context.signal.throwIfAborted();
  return context.network.endpoint({ host: settings.host, port: settings.port });
}

/** What is known of a freshly opened connection. */
export interface ServerInfo {
  readonly mariadb: boolean;
  /** The name of the server and its version, to show: `MariaDB 11.4.2`. */
  readonly version: string;
  /** The number by which the server knows the connection, to cut it. */
  readonly connectionId: number;
  /** The server mode, without what changes how a query or a value is read. */
  readonly sqlMode: string;
}

/** Which server a connection type is for. */
export type ServerKind = "mysql" | "mariadb";

/**
 * Why this connection type cannot be used with the server that answered, or `undefined` if they
 * match. A server is MariaDB if its version says so; the rest is treated as MySQL.
 */
export function wrongServer(kind: ServerKind, info: ServerInfo): SourceError | undefined {
  if (info.mariadb === (kind === "mariadb")) return undefined;
  return new SourceError("configuration", "The server is not the type of this connection", {
    sourceMessage: info.mariadb
      ? "Este servidor es MariaDB: crea la conexión con el tipo «Base de datos MariaDB». / This server is MariaDB: create the connection with the “MariaDB database” type."
      : "Este servidor no es MariaDB: crea la conexión con el tipo «Base de datos MySQL». / This server is not MariaDB: create the connection with the “MySQL database” type.",
  });
}

/**
 * Modes that change how the query text is read (the quotes, the backslash) or which value arrives,
 * and the compound names that bring them. The session removes them from the server mode.
 */
const UNWANTED_MODES = new Set([
  "ANSI_QUOTES",
  "NO_BACKSLASH_ESCAPES",
  "PAD_CHAR_TO_FULL_LENGTH",
  "EMPTY_STRING_IS_NULL",
  "ANSI",
  "DB2",
  "MAXDB",
  "MSSQL",
  "ORACLE",
  "POSTGRESQL",
  "MYSQL323",
  "MYSQL40",
]);

export function sessionSqlMode(serverMode: string): string {
  return serverMode
    .split(",")
    .filter((mode) => /^[A-Z0-9_]+$/.test(mode) && !UNWANTED_MODES.has(mode))
    .join(",");
}

/** The value of `sql_select_limit` that trims nothing. */
export const NO_ROW_LIMIT = "18446744073709551615";

/**
 * The first thing asked of a new connection. Before that, the global row cap the server may bring
 * is removed: it would trim the catalog and the permissions without warning.
 */
export async function serverInfo(connection: Connection): Promise<ServerInfo> {
  await ownQuery(connection, `SET @@SESSION.sql_select_limit = ${NO_ROW_LIMIT}`);
  const [row] = await ownQuery(connection, "SELECT VERSION(), CONNECTION_ID(), @@SESSION.sql_mode");
  const full = String(row?.[0] ?? "");
  const mariadb = /mariadb/i.test(full);
  const number = /^\d+(\.\d+){0,2}/.exec(full)?.[0] ?? "";
  const connectionId = Number(row?.[1]);
  if (!row || !Number.isSafeInteger(connectionId)) throw lostConnection();
  return {
    mariadb,
    version: `${mariadb ? "MariaDB" : "MySQL"} ${number}`.trim(),
    connectionId,
    sqlMode: sessionSqlMode(String(row[2] ?? "")),
  };
}
