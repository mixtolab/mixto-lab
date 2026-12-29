/**
 * The encryption of the connection to the app database (ADR 0120). The database user's password
 * travels on every connection: if the database is on another machine that the installation did not
 * declare, the app and the commands that connect require it to go encrypted and verified.
 *
 * **It looks at what the driver is going to do, not at what the address says.** `pg` puts together
 * `sslmode`, `ssl=true`, `PGSSLMODE`, `?host=` and `PGHOST` into an already resolved `ssl` and
 * `host`. Here a client is built with the same configuration as the pool (`poolConfig`), without
 * connecting, and those two are read. There is no second list of words that could drift from the
 * driver's: if `pg` changes what `require` means, the rule sees it (and its test with the table of
 * forms goes red).
 */
import {
  type AppConfig,
  allowsPlaintext,
  type ConfigProblem,
  configInvalidError,
  configSchema,
  disabledTlsProblems,
  isOwnMachineHost,
} from "@mixto/core";
import { Client } from "pg";
import { poolConfig } from "./client";

/**
 * How the connection will travel:
 * - `none`: without TLS, in the clear.
 * - `unverified`: encrypted, but without checking who answers (`no-verify`, or `require` with libpq
 *   semantics). Anyone in the middle can pass themselves off as the database.
 * - `verified`: encrypted and with the server certificate checked.
 */
export type DatabaseTransport = "none" | "unverified" | "verified";

export interface DatabaseTransportReading {
  readonly transport: DatabaseTransport;
  /** Whom the driver connects to: that of the address, `?host=` or `PGHOST`. */
  readonly host: string;
  /**
   * The port it connects to: that of the address, `?port=` or `PGPORT`, or 5432. With a Unix socket
   * it is the socket number. The connector rule uses it to not let them reach the app database (ADR
   * 0121).
   */
  readonly port: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function transportOf(ssl: unknown): DatabaseTransport {
  if (!ssl) return "none";
  if (ssl === true) return "verified";
  // A form that is not recognized is not taken as verified.
  if (!isRecord(ssl)) return "unverified";
  // With libpq semantics, `verify-ca` checks the certificate chain and not the server name: it
  // brings its own `checkServerIdentity`. Any certificate from the same authority passes as the database.
  if (ssl.checkServerIdentity !== undefined) return "unverified";
  return ssl.rejectUnauthorized === false ? "unverified" : "verified";
}

/**
 * What the driver will do with this address, or `undefined` if it cannot read it (an `sslmode` that
 * does not exist, a certificate file that is not there). The driver's error is not copied: it names
 * paths, and that of a badly written address may name the address.
 */
export function readDatabaseTransport(url: string): DatabaseTransportReading | undefined {
  let client: Client | undefined;
  try {
    client = new Client(poolConfig(url));
    const parameters: unknown = Reflect.get(client, "connectionParameters");
    if (!isRecord(parameters)) return undefined;
    const host = parameters.host;
    const port = Number(parameters.port);
    // A port the driver does not understand is not guessed: the address cannot be read.
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return undefined;
    return {
      transport: transportOf(parameters.ssl),
      host: typeof host === "string" && host !== "" ? host : "localhost",
      port,
    };
  } catch {
    return undefined;
  } finally {
    // `new Client` builds its socket without connecting it: it leaves nothing open, but it is
    // released all the same.
    client?.connection.stream.destroy();
  }
}

type TransportConfig = Pick<AppConfig, "DATABASE_URL" | "PLAINTEXT_NETWORKS">;

/**
 * The problems of the connection to the database. Empty if it goes encrypted and verified, or if
 * the database is on the same machine (a Unix socket too) or on a server that the installation
 * declared in `PLAINTEXT_NETWORKS`. No text carries the address, which brings the password: only
 * the variable, the server and what is missing.
 */
export function databaseTransportProblems(config: TransportConfig): ConfigProblem[] {
  const reading = readDatabaseTransport(config.DATABASE_URL);
  if (reading === undefined) {
    return [
      {
        variable: "DATABASE_URL",
        problem: "could not be read by the database driver: check its sslmode and ssl settings",
      },
    ];
  }
  if (reading.transport === "verified") return [];
  // A Unix socket (`host` is a path) is the same machine.
  if (reading.host.startsWith("/") || isOwnMachineHost(reading.host)) return [];
  if (allowsPlaintext(reading.host, config.PLAINTEXT_NETWORKS)) return [];
  const host = reading.host.slice(0, 253);
  const found =
    reading.transport === "none"
      ? `has no TLS to ${host}`
      : `encrypts the connection to ${host} without checking its certificate`;
  return [
    {
      variable: "DATABASE_URL",
      problem: `${found}, which is not this machine or a server in PLAINTEXT_NETWORKS, so anyone in between could read the password of the database. Add sslmode=verify-full to the address, or, if that network is yours and you trust it, add the server to PLAINTEXT_NETWORKS`,
    },
  ];
}

/**
 * Throws `config_invalid`, like `loadConfig`, if the app database does not go encrypted and
 * verified.
 */
export function assertDatabaseTransport(config: TransportConfig): void {
  const problems = databaseTransportProblems(config);
  if (problems.length > 0) throw configInvalidError(problems);
}

const commandConfig = configSchema.pick({ DATABASE_URL: true, PLAINTEXT_NETWORKS: true });

/**
 * What a command that connects to the database (migrate, `reset-link`) checks before opening
 * anything: the same rules as the app for the address, the encryption and the certificates. No
 * problem repeats a value: the database address carries its password.
 */
export function readDatabaseCommandConfig(
  env: Record<string, string | undefined>,
): { ok: true; databaseUrl: string } | { ok: false; problems: ConfigProblem[] } {
  const clean = {
    DATABASE_URL: env.DATABASE_URL?.trim() || undefined,
    PLAINTEXT_NETWORKS: env.PLAINTEXT_NETWORKS?.trim() || undefined,
  };
  const result = commandConfig.safeParse(clean);
  const problems: ConfigProblem[] = result.success
    ? databaseTransportProblems(result.data)
    : result.error.issues.map((issue) => {
        const variable = String(issue.path[0] ?? "(unknown)");
        const missing = clean[variable as keyof typeof clean] === undefined;
        return { variable, problem: missing ? "is missing" : issue.message };
      });
  problems.push(...disabledTlsProblems(env));
  if (result.success && problems.length === 0) {
    return { ok: true, databaseUrl: result.data.DATABASE_URL };
  }
  return { ok: false, problems };
}
