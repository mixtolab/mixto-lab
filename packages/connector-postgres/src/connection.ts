/**
 * Opening a connection to Postgres through the context's network gateway, and cutting what runs.
 *
 * The connector never resolves names or opens sockets on its own: it asks for the destination from
 * `context.network.endpoint` and the library connects to that address, already checked. The name
 * the person wrote travels apart to check the certificate.
 */
import {
  type ConnectorContext,
  type FieldValues,
  type NetworkEndpoint,
  SourceError,
} from "@mixto/connectors";
import { Client } from "pg";
import { toSourceError } from "./errors";
import type { SslMode } from "./manifest";

/** The connection data, already validated against the manifest. */
export interface PostgresSettings {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly sslMode: SslMode;
}

export function settingsOf(config: FieldValues): PostgresSettings {
  const text = (key: string): string => {
    const value = config[key];
    return typeof value === "string" ? value : "";
  };
  const port = config.port;
  const mode = config.sslMode;
  return {
    host: text("host"),
    port: typeof port === "number" ? port : 5432,
    database: text("database"),
    user: text("user"),
    password: text("password"),
    sslMode: mode === "require" || mode === "disable" ? mode : "verify-full",
  };
}

/**
 * With how many extra digits the server writes a floating point decimal (`extra_float_digits`).
 * With this value it writes it in full: read back it is the same number. From 0 downwards it rounds
 * it. The session asks for it on opening and sets it again in each batch (`session.ts`), because
 * the query can change it.
 */
export const FLOAT_DIGITS = 3;

/**
 * What is asked of each session on opening it. Everything is set here so that the result does not
 * depend on how the server is configured or on the time zone of whoever connects:
 * - Instants come out in UTC and dates in ISO format.
 * - Floating point decimals come out in full.
 * - The session starts read-only.
 * - In a text between single quotes the backslash is one more character, as the dialect declares
 *   (`stringEscape: "doubled"`). A server, a database or an account may bring it the other way
 *   around (`standard_conforming_strings = off`): what the session asks on opening overrides that,
 *   and so the parser and the read-only filter read texts the same as the server.
 */
const SESSION_OPTIONS = [
  "-c TimeZone=UTC",
  "-c DateStyle=ISO,YMD",
  `-c extra_float_digits=${FLOAT_DIGITS}`,
  "-c bytea_output=hex",
  "-c default_transaction_read_only=on",
  "-c standard_conforming_strings=on",
].join(" ");

/** Is what was written a numeric address (IPv4 or IPv6) and not a name? */
function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

/** How long is waited for the server to answer on connecting. */
export const CONNECT_TIMEOUT_MS = 15_000;

/** Like `AbortSignal.any`, but to wait for a promise: it stops being awaited on cancelling. */
export async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
    // If it stopped being awaited, what happens later with `work` no longer matters to anyone.
    work.catch(() => {});
  }
}

/** Closes without waiting and without failing: for what is no longer good. */
export function dispose(client: Client): void {
  client.end().catch(() => {});
}

/** Connects to the address the network gateway checked. Each failure comes out as a source error. */
export async function connectClient(
  settings: PostgresSettings,
  endpoint: NetworkEndpoint,
  signal: AbortSignal,
): Promise<Client> {
  const client = new Client({
    host: endpoint.host,
    port: endpoint.port,
    database: settings.database,
    user: settings.user,
    password: settings.password,
    ssl:
      settings.sslMode === "disable"
        ? false
        : {
            rejectUnauthorized: settings.sslMode === "verify-full",
            // The certificate is checked against what the person wrote, never against the address
            // connected to (which may be the local end of a transport). A name also travels to the
            // server; a numeric address cannot be given to it.
            ...(isIpLiteral(endpoint.serverName)
              ? { host: endpoint.serverName }
              : { servername: endpoint.serverName }),
          },
    options: SESSION_OPTIONS,
    application_name: "mixto",
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });
  // An idle connection the server cuts must not bring down the process: it is noticed on using it.
  client.on("error", () => {});
  try {
    await untilAborted(client.connect(), signal);
  } catch (error) {
    dispose(client);
    if (signal.aborted) throw error;
    throw toSourceError(error);
  }
  return client;
}

/** Asks the network gateway for the server address. */
export async function resolveEndpoint(
  settings: PostgresSettings,
  context: ConnectorContext,
): Promise<NetworkEndpoint> {
  context.signal.throwIfAborted();
  return context.network.endpoint({ host: settings.host, port: settings.port });
}

/** How long is waited, in total, for the server to receive the cut request. */
export const CANCEL_TIMEOUT_MS = 5000;

/**
 * Asks the server to cut what a connection is running, from another connection. Returns whether it
 * managed it: if not, the caller gives the connection up as lost.
 *
 * That the server answers is not enough: it answers no when that process does not exist or is not
 * its own (for example, with a connection broker in between, which delivers another number).
 */
export async function cancelBackend(
  settings: PostgresSettings,
  endpoint: NetworkEndpoint,
  processId: number,
): Promise<boolean> {
  if (!Number.isInteger(processId) || processId <= 0) return false;
  const signal = AbortSignal.timeout(CANCEL_TIMEOUT_MS);
  let other: Client | undefined;
  try {
    other = await connectClient(settings, endpoint, signal);
    const asked = other.query<[unknown]>({
      text: "select pg_cancel_backend($1)",
      values: [processId],
      rowMode: "array",
    });
    const { rows } = await untilAborted(asked, signal);
    return rows[0]?.[0] === true;
  } catch {
    return false;
  } finally {
    if (other) dispose(other);
  }
}

export function lostConnection(): SourceError {
  return new SourceError("unavailable", "The connection to the server was lost");
}
