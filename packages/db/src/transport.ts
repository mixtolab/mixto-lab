/**
 * El cifrado de la conexión a la base de la app (ADR 0120). La clave del usuario de la
 * base viaja en cada conexión: si la base está en otra máquina que la instalación no declaró, la
 * app y los comandos que se conectan exigen que vaya cifrada y verificada.
 *
 * **Mira lo que el conductor va a hacer, no lo que dice la dirección.** `pg` junta `sslmode`,
 * `ssl=true`, `PGSSLMODE`, `?host=` y `PGHOST` en un `ssl` y un `host` ya resueltos. Aquí se arma un
 * cliente con la misma configuración que el pool (`poolConfig`), sin conectar, y se leen esos dos.
 * No hay una segunda lista de palabras que pueda separarse de la del conductor: si `pg` cambia lo
 * que significa `require`, la regla lo ve (y su prueba con la tabla de formas da rojo).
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
 * Cómo viajará la conexión:
 * - `none`: sin TLS, en claro.
 * - `unverified`: cifrada, pero sin comprobar quién contesta (`no-verify`, o `require` con la
 *   semántica de libpq). Cualquiera en medio puede hacerse pasar por la base.
 * - `verified`: cifrada y con el certificado del servidor comprobado.
 */
export type DatabaseTransport = "none" | "unverified" | "verified";

export interface DatabaseTransportReading {
  readonly transport: DatabaseTransport;
  /** A quién conecta el conductor: el de la dirección, `?host=` o `PGHOST`. */
  readonly host: string;
  /**
   * El puerto al que conecta: el de la dirección, `?port=` o `PGPORT`, o 5432. Con un socket de
   * Unix es el número del socket. Lo usa la regla de los conectores para no dejarlos llegar a la
   * base de la app (ADR 0121).
   */
  readonly port: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function transportOf(ssl: unknown): DatabaseTransport {
  if (!ssl) return "none";
  if (ssl === true) return "verified";
  // Una forma que no se reconoce no se da por verificada.
  if (!isRecord(ssl)) return "unverified";
  // With libpq semantics, `verify-ca` checks the certificate chain and not the server name: it
  // brings its own `checkServerIdentity`. Any certificate from the same authority passes as the database.
  if (ssl.checkServerIdentity !== undefined) return "unverified";
  return ssl.rejectUnauthorized === false ? "unverified" : "verified";
}

/**
 * Lo que el conductor hará con esta dirección, o `undefined` si no la puede leer (un `sslmode` que
 * no existe, un archivo de certificado que no está). El error del conductor no se copia: nombra
 * rutas, y el de una dirección mal escrita puede nombrar la dirección.
 */
export function readDatabaseTransport(url: string): DatabaseTransportReading | undefined {
  let client: Client | undefined;
  try {
    client = new Client(poolConfig(url));
    const parameters: unknown = Reflect.get(client, "connectionParameters");
    if (!isRecord(parameters)) return undefined;
    const host = parameters.host;
    const port = Number(parameters.port);
    // Un puerto que el conductor no entiende no se adivina: la dirección no se puede leer.
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return undefined;
    return {
      transport: transportOf(parameters.ssl),
      host: typeof host === "string" && host !== "" ? host : "localhost",
      port,
    };
  } catch {
    return undefined;
  } finally {
    // `new Client` arma su socket sin conectarlo: no deja nada abierto, pero se suelta igual.
    client?.connection.stream.destroy();
  }
}

type TransportConfig = Pick<AppConfig, "DATABASE_URL" | "PLAINTEXT_NETWORKS">;

/**
 * Los problemas de la conexión a la base. Vacío si va cifrada y verificada, o
 * si la base está en la propia máquina (un socket de Unix también) o en un servidor que la
 * instalación declaró en `PLAINTEXT_NETWORKS`. Ningún texto lleva la dirección, que trae la clave:
 * solo la variable, el servidor y qué falta.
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
  // Un socket de Unix (`host` es una ruta) es la propia máquina.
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

/** Lanza `config_invalid`, como `loadConfig`, si la base de la app no va cifrada y verificada. */
export function assertDatabaseTransport(config: TransportConfig): void {
  const problems = databaseTransportProblems(config);
  if (problems.length > 0) throw configInvalidError(problems);
}

const commandConfig = configSchema.pick({ DATABASE_URL: true, PLAINTEXT_NETWORKS: true });

/**
 * Lo que un comando que se conecta a la base (migrar, `reset-link`) revisa antes de abrir nada:
 * las mismas reglas de la app para la dirección, el cifrado y los certificados. Ningún problema
 * repite un valor: la dirección de la base lleva su clave.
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
