/**
 * Abrir una conexión a Postgres por la puerta a la red del contexto, y cortar lo que corre.
 *
 * El conector nunca resuelve nombres ni abre sockets por su cuenta: pide el destino a
 * `context.network.endpoint` y a esa dirección, ya revisada, conecta la librería. El nombre que
 * escribió la persona viaja aparte para comprobar el certificado.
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

/** Los datos de la conexión, ya validados contra el manifiesto. */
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
 * Con cuántos dígitos de más escribe el servidor un decimal de punto flotante
 * (`extra_float_digits`). Con este valor lo escribe completo: leído de vuelta es el mismo número.
 * De 0 para abajo lo redondea. La sesión lo pide al abrirse y lo vuelve a fijar en cada lote
 * (`session.ts`), porque la consulta lo puede cambiar.
 */
export const FLOAT_DIGITS = 3;

/**
 * Lo que se le pide a cada sesión al abrirla. Todo se fija aquí para que el resultado no dependa
 * de cómo esté configurado el servidor ni de la zona horaria de quien conecta:
 * - Los instantes salen en UTC y las fechas en formato ISO.
 * - Los decimales de punto flotante salen completos.
 * - La sesión parte en solo lectura.
 * - En un texto entre comillas simples la barra invertida es un carácter más, como declara el
 *   dialecto (`stringEscape: "doubled"`). Un servidor, una base o una cuenta pueden traerlo al
 *   revés (`standard_conforming_strings = off`): lo que pide la sesión al abrirse pasa por encima
 *   de eso, y así el analizador y el filtro de solo lectura leen los textos igual que el servidor.
 */
const SESSION_OPTIONS = [
  "-c TimeZone=UTC",
  "-c DateStyle=ISO,YMD",
  `-c extra_float_digits=${FLOAT_DIGITS}`,
  "-c bytea_output=hex",
  "-c default_transaction_read_only=on",
  "-c standard_conforming_strings=on",
].join(" ");

/** ¿Lo escrito es una dirección numérica (IPv4 o IPv6) y no un nombre? */
function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

/** Cuánto se espera a que el servidor conteste al conectar. */
export const CONNECT_TIMEOUT_MS = 15_000;

/** Como `AbortSignal.any`, pero para esperar una promesa: se deja de esperar al cancelar. */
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
    // Si se dejó de esperar, lo que pase después con `work` ya no le importa a nadie.
    work.catch(() => {});
  }
}

/** Cierra sin esperar y sin fallar: para lo que ya no sirve. */
export function dispose(client: Client): void {
  client.end().catch(() => {});
}

/** Conecta con la dirección que la puerta a la red revisó. Cada falla sale como error de la fuente. */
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
            // El certificado se comprueba contra lo que escribió la persona, nunca contra la
            // dirección a la que se conecta (que puede ser el extremo local de un transporte).
            // Un nombre viaja además al servidor; una dirección numérica no se le puede indicar.
            ...(isIpLiteral(endpoint.serverName)
              ? { host: endpoint.serverName }
              : { servername: endpoint.serverName }),
          },
    options: SESSION_OPTIONS,
    application_name: "mixto",
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });
  // Una conexión ociosa que el servidor corta no debe tumbar el proceso: se nota al usarla.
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

/** Pide la dirección del servidor a la puerta a la red. */
export async function resolveEndpoint(
  settings: PostgresSettings,
  context: ConnectorContext,
): Promise<NetworkEndpoint> {
  context.signal.throwIfAborted();
  return context.network.endpoint({ host: settings.host, port: settings.port });
}

/** Cuánto se espera, en total, a que el servidor reciba el pedido de corte. */
export const CANCEL_TIMEOUT_MS = 5000;

/**
 * Le pide al servidor que corte lo que corre una conexión, desde otra conexión. Devuelve si lo
 * logró: si no, quien llama deja la conexión por perdida.
 *
 * Que el servidor conteste no basta: contesta que no cuando ese proceso no existe o no es suyo
 * (por ejemplo, con un intermediario de conexiones entre medio, que entrega otro número).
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
