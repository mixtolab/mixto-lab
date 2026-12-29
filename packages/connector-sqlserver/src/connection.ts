/**
 * Opening a connection to SQL Server through the context's network gateway, and the connector's own
 * queries.
 *
 * The connector never resolves names or opens sockets on its own. The driver is given how to get
 * there: for each server it wants to get into (also the one a managed service indicates when
 * redirecting) the destination is requested from `context.network.endpoint`, and the driver
 * connects to that address, already checked. The certificate is checked against the server name,
 * never against the address.
 */
import { setTimeout as pause } from "node:timers/promises";
import type { ConnectorContext, FieldValues } from "@mixto/connectors";
import { Connection, connectInSequence, Request } from "@mixto/source-kit/tds";
import { lostConnection, serverNumberOf, toSourceError } from "./errors";
import type { SslMode } from "./manifest";

/** The connection data, already validated against the manifest. */
export interface SqlServerSettings {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly sslMode: SslMode;
  /**
   * Whoever administers the connection accepted querying even if the server has links to others.
   */
  readonly allowLinkedServers: boolean;
}

export function settingsOf(config: FieldValues): SqlServerSettings {
  const text = (key: string): string => {
    const value = config[key];
    return typeof value === "string" ? value : "";
  };
  const port = config.port;
  const mode = config.sslMode;
  return {
    host: text("host"),
    port: typeof port === "number" ? port : 1433,
    database: text("database"),
    user: text("user"),
    password: text("password"),
    sslMode: mode === "require" || mode === "disable" ? mode : "verify-full",
    allowLinkedServers: config.allowLinkedServers === true,
  };
}

/** How long is waited for the server to answer on connecting. */
export const CONNECT_TIMEOUT_MS = 15_000;
/** How long is waited for the server to confirm a cut before closing the connection. */
export const CANCEL_TIMEOUT_MS = 5000;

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

/**
 * The errors that go away on their own on asking again, because someone else was administering the
 * server: chosen as the victim of a deadlock (1205), session cut (596) and a database that was
 * deleted or changed state while being looked at (911, 913, 916, 942, 952).
 */
const PASSING_ERRORS = new Set([596, 911, 913, 916, 942, 952, 1205]);
/** How long is let pass between one attempt and the next, at most. */
const LONGEST_PAUSE_MS = 1000;

/**
 * Runs a query of its own, which only reads, and repeats it if it fell through a passing server
 * error. It ends when it answers, fails for something else or the signal fires; then the last error
 * comes out.
 */
export async function retryPassing<T>(signal: AbortSignal, attempt: () => Promise<T>): Promise<T> {
  for (let wait = 10; ; wait = Math.min(LONGEST_PAUSE_MS, wait * 2)) {
    try {
      return await attempt();
    } catch (error) {
      if (signal.aborted || !PASSING_ERRORS.has(serverNumberOf(error) ?? 0)) throw error;
      await pause(wait, undefined, { signal }).catch(() => {
        throw error;
      });
    }
  }
}

/** Closes without waiting and without failing: for what is no longer good. */
export function dispose(connection: Connection): void {
  try {
    connection.close();
  } catch {
    // It was already closed.
  }
}

/** Connects through the network gateway. Each failure comes out as a source error. */
export async function connectDriver(
  settings: SqlServerSettings,
  context: ConnectorContext,
  signal: AbortSignal,
): Promise<Connection> {
  signal.throwIfAborted();
  // What the network gateway rejected: the driver would wrap it as a failure of its own.
  let refused: unknown;
  // The driver calls it with the destination, its way of resolving names and the cut signal, even
  // if its types do not say so.
  const dial = async (...[target, lookup, stop]: Partial<Parameters<typeof connectInSequence>>) => {
    if (!target || !lookup || !stop) throw new Error("The driver did not say where to connect");
    let endpoint: Awaited<ReturnType<ConnectorContext["network"]["endpoint"]>>;
    try {
      endpoint = await context.network.endpoint({
        host: target.host ?? settings.host,
        port: target.port ?? settings.port,
      });
    } catch (error) {
      refused = error;
      throw error;
    }
    return connectInSequence({ host: endpoint.host, port: endpoint.port }, lookup, stop);
  };
  const connection = new Connection({
    server: settings.host,
    authentication: {
      type: "default",
      options: { userName: settings.user, password: settings.password },
    },
    options: {
      database: settings.database,
      port: settings.port,
      connector: dial,
      encrypt: settings.sslMode !== "disable",
      trustServerCertificate: settings.sslMode !== "verify-full",
      cryptoCredentialsDetails: { minVersion: "TLSv1.2" },
      connectTimeout: CONNECT_TIMEOUT_MS,
      cancelTimeout: CANCEL_TIMEOUT_MS,
      // The deadline of a query is counted by the session, with its own clock.
      requestTimeout: 0,
      maxRetriesOnTransientErrors: 0,
      appName: "mixto",
      useUTC: true,
      // The language, the first day of the week and the date order are the account's, not those the
      // driver would set on its own.
      language: null,
      datefirst: null,
      dateFormat: null,
      useColumnNames: false,
      abortTransactionOnError: true,
    },
  });
  // What the server said before rejecting the login: the driver does not leave it in the error.
  const numbers: number[] = [];
  const note = (message: { number: number }) => numbers.push(message.number);
  connection.on("errorMessage", note);
  // A connection the server cuts must not bring down the process: it is noticed on using it.
  connection.on("error", () => {});
  const connected = new Promise<void>((resolve, reject) => {
    connection.connect((error) => (error ? reject(error) : resolve()));
  });
  try {
    await untilAborted(connected, signal);
  } catch (error) {
    dispose(connection);
    if (signal.aborted) throw error;
    throw toSourceError(refused ?? error, numbers);
  }
  connection.off("errorMessage", note);
  return connection;
}

/** A query of the connector's own (never text from a person), with rows as lists. */
export function ownQuery(connection: Connection, sql: string): Promise<unknown[][]> {
  return new Promise((resolve, reject) => {
    const rows: unknown[][] = [];
    const request = new Request(sql, (error) => {
      if (error) reject(error);
      else resolve(rows);
    });
    request.on("row", (columns: readonly { value: unknown }[]) => {
      rows.push(columns.map((column) => column.value));
    });
    connection.execSqlBatch(request);
  });
}

/** What is known of a freshly opened connection. */
export interface ServerInfo {
  /** The name of the server and its version, to show: `SQL Server 16.0.4135`. */
  readonly version: string;
  /** The kind of engine the server says (5 is the managed single database). */
  readonly engineEdition: number;
}

const INFO_SQL = `
SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(128)),
       CAST(SERVERPROPERTY('EngineEdition') AS int)`;

export async function serverInfo(connection: Connection): Promise<ServerInfo> {
  const [row] = await ownQuery(connection, INFO_SQL);
  const engineEdition = Number(row?.[1]);
  if (!row || !Number.isSafeInteger(engineEdition)) throw lostConnection();
  const number = /^\d+(\.\d+){0,2}/.exec(String(row[0] ?? ""))?.[0] ?? "";
  return { engineEdition, version: `SQL Server ${number}`.trim() };
}
