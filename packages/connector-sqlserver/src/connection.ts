/**
 * Abrir una conexión a SQL Server por la puerta a la red del contexto, y las consultas propias del
 * conector.
 *
 * El conector nunca resuelve nombres ni abre sockets por su cuenta. Al controlador se le da cómo
 * llegar: para cada servidor al que quiera entrar (también el que le indique un servicio
 * administrado al redirigir) se pide el destino a `context.network.endpoint`, y el controlador
 * conecta a esa dirección, ya revisada. El certificado se comprueba contra el nombre del servidor,
 * nunca contra la dirección.
 */
import { setTimeout as pause } from "node:timers/promises";
import type { ConnectorContext, FieldValues } from "@mixto/connectors";
import { Connection, connectInSequence, Request } from "@mixto/source-kit/tds";
import { lostConnection, serverNumberOf, toSourceError } from "./errors";
import type { SslMode } from "./manifest";

/** Los datos de la conexión, ya validados contra el manifiesto. */
export interface SqlServerSettings {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly sslMode: SslMode;
  /** Quien administra la conexión aceptó consultar aunque el servidor tenga enlaces a otros. */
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

/** Cuánto se espera a que el servidor conteste al conectar. */
export const CONNECT_TIMEOUT_MS = 15_000;
/** Cuánto se espera a que el servidor confirme un corte antes de cerrar la conexión. */
export const CANCEL_TIMEOUT_MS = 5000;

/** Como `AbortSignal.any`, pero para esperar una promesa: se deja de esperar al cancelar. */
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
    // Si se dejó de esperar, lo que pase después con `work` ya no le importa a nadie.
    work.catch(() => {});
  }
}

/**
 * Los errores que se van solos al volver a preguntar, porque alguien más estaba administrando el
 * servidor: elegida como víctima de un interbloqueo (1205), sesión cortada (596) y una base que
 * se borró o cambió de estado mientras se miraba (911, 913, 916, 942, 952).
 */
const PASSING_ERRORS = new Set([596, 911, 913, 916, 942, 952, 1205]);
/** Cuánto se deja pasar entre un intento y el siguiente, como mucho. */
const LONGEST_PAUSE_MS = 1000;

/**
 * Corre una consulta propia, que solo lee, y la repite si cayó por un error pasajero del servidor.
 * Termina cuando contesta, falla por otra cosa o se cumple la señal; ahí sale el último error.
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

/** Cierra sin esperar y sin fallar: para lo que ya no sirve. */
export function dispose(connection: Connection): void {
  try {
    connection.close();
  } catch {
    // Ya estaba cerrada.
  }
}

/** Conecta por la puerta a la red. Cada falla sale como error de la fuente. */
export async function connectDriver(
  settings: SqlServerSettings,
  context: ConnectorContext,
  signal: AbortSignal,
): Promise<Connection> {
  signal.throwIfAborted();
  // Lo que rechazó la puerta a la red: el controlador lo envolvería como una falla suya.
  let refused: unknown;
  // El controlador la llama con el destino, su forma de resolver nombres y la señal de corte,
  // aunque sus tipos no lo digan.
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
      // El plazo de una consulta lo cuenta la sesión, con su propio reloj.
      requestTimeout: 0,
      maxRetriesOnTransientErrors: 0,
      appName: "mixto",
      useUTC: true,
      // El idioma, el primer día de la semana y el orden de la fecha son los de la cuenta, no los
      // que el controlador pondría por su cuenta.
      language: null,
      datefirst: null,
      dateFormat: null,
      useColumnNames: false,
      abortTransactionOnError: true,
    },
  });
  // Lo que el servidor dijo antes de rechazar la entrada: el controlador no lo deja en el error.
  const numbers: number[] = [];
  const note = (message: { number: number }) => numbers.push(message.number);
  connection.on("errorMessage", note);
  // Una conexión que el servidor corta no debe tumbar el proceso: se nota al usarla.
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

/** Una consulta propia del conector (nunca texto de una persona), con las filas como listas. */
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

/** Lo que se sabe de una conexión recién abierta. */
export interface ServerInfo {
  /** Cómo se llama el servidor y su versión, para mostrar: `SQL Server 16.0.4135`. */
  readonly version: string;
  /** La clase de motor que dice el servidor (5 es la base única administrada). */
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
