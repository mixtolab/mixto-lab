/**
 * Abrir una conexión a MySQL o MariaDB por la puerta a la red del contexto, y cortar lo que corre.
 *
 * El conector nunca resuelve nombres ni abre sockets por su cuenta: pide el destino a
 * `context.network.endpoint` y a esa dirección, ya revisada, conecta la librería. El certificado
 * se comprueba contra lo que escribió la persona (`endpoint.serverName`), nunca contra la
 * dirección.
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

/** Los datos de la conexión, ya validados contra el manifiesto. */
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

/** Cuánto se espera a que el servidor conteste al conectar. */
export const CONNECT_TIMEOUT_MS = 15_000;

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

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

/** ¿El certificado es de `serverName`? Devuelve por qué no, o `undefined` si lo es. */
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
 * Hace que la librería compruebe el nombre del certificado contra `serverName` antes de mandar la
 * credencial, y que anuncie ese nombre al servidor (SNI).
 *
 * La librería toma el nombre de `config.host`, que aquí es la dirección que revisó la puerta a la
 * red: sin esto compararía el certificado con `localhost`. El enganche es sobre `startTLS`, que
 * corre entre el cifrado y la autenticación. Si una versión de la librería dejara de llamarlo, la
 * conexión falla (`checked`): nunca pasa sin revisar. Cubierto por `mysql.tls.test.ts`.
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

/** Cierra sin esperar y sin fallar: para lo que ya no sirve. */
export function dispose(connection: Connection): void {
  try {
    connection.destroy();
  } catch {
    // Ya estaba cerrada.
  }
}

function sslOf(mode: Exclude<SslMode, "disable">) {
  return {
    rejectUnauthorized: mode === "verify-full",
    // El nombre lo comprueba `pinIdentity`: la librería lo haría contra la dirección.
    verifyIdentity: false,
    minVersion: "TLSv1.2",
  };
}

/** Conecta con la dirección que la puerta a la red revisó. Cada falla sale como error de la fuente. */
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
    // Fechas, horas, enteros grandes y decimales llegan como texto, y las filas como listas.
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    jsonStrings: true,
    rowsAsArray: true,
    typeCast: (field, next) =>
      field.type === "GEOMETRY" || field.type === "VECTOR" ? field.buffer() : next(),
    // Sin generar código a partir de lo que dice el servidor (nombres de columnas).
    disableEval: true,
    // Una sentencia por pedido, y el servidor nunca le puede pedir un archivo a este equipo.
    multipleStatements: false,
    flags: ["-LOCAL_FILES"],
    ...(settings.sslMode === "disable" ? {} : { ssl: sslOf(settings.sslMode) }),
    // Sin cifrado, MySQL 8 pide cifrar la contraseña con su clave pública, que viaja sin cifrar.
    // Quien elige no cifrar ya la expone a quien esté en la red (ver la ayuda del campo).
    allowPublicKeyRetrieval: settings.sslMode === "disable",
    connectTimeout: CONNECT_TIMEOUT_MS,
    connectAttributes: { program_name: "mixto" },
  });
  // Una conexión ociosa que el servidor corta no debe tumbar el proceso: se nota al usarla.
  connection.on("error", () => {});
  const checked =
    settings.sslMode === "verify-full" ? pinIdentity(connection, endpoint.serverName) : () => true;
  // La dirección ya se usó para abrir el socket; de aquí en adelante `host` solo es el nombre que
  // se anuncia al cifrar.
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

/** Una consulta propia del conector (nunca texto de una persona), con las filas como listas. */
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

/** Como `ownQuery`, con los valores aparte: los une el servidor, no la librería. */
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

/** Cuánto se espera, en total, a que el servidor reciba el pedido de corte. */
export const CANCEL_TIMEOUT_MS = 5000;

/**
 * Qué pasó con un pedido de corte: el servidor lo aplicó (`killed`), seguro que no lo aplicó
 * porque no salió o lo rechazó (`not_applied`), o salió y no se sabe (`unknown`), y entonces
 * todavía podría caerle a lo que la conexión haga después.
 */
export type KillOutcome = "killed" | "not_applied" | "unknown";

/**
 * Le pide al servidor que corte lo que hace una conexión, desde otra conexión. `query` corta solo
 * la consulta y deja la conexión; `connection` cierra la conexión entera. La otra conexión puede
 * no abrirse (un tope de conexiones por usuario, el servidor lleno).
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

/** Pide la dirección del servidor a la puerta a la red. */
export async function resolveEndpoint(
  settings: MysqlSettings,
  context: ConnectorContext,
): Promise<NetworkEndpoint> {
  context.signal.throwIfAborted();
  return context.network.endpoint({ host: settings.host, port: settings.port });
}

/** Lo que se sabe de una conexión recién abierta. */
export interface ServerInfo {
  readonly mariadb: boolean;
  /** Cómo se llama el servidor y su versión, para mostrar: `MariaDB 11.4.2`. */
  readonly version: string;
  /** El número con que el servidor conoce la conexión, para cortarla. */
  readonly connectionId: number;
  /** El modo del servidor, sin lo que cambia cómo se lee una consulta o un valor. */
  readonly sqlMode: string;
}

/** Para qué servidor es un tipo de conexión. */
export type ServerKind = "mysql" | "mariadb";

/**
 * Por qué no se puede usar este tipo de conexión con el servidor que contestó, o `undefined` si
 * calzan. Un servidor es MariaDB si su versión lo dice; el resto se trata como MySQL.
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
 * Modos que cambian cómo se lee el texto de la consulta (las comillas, la barra invertida) o qué
 * valor llega, y los nombres compuestos que los traen. La sesión los quita del modo del servidor.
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

/** El valor de `sql_select_limit` que no recorta nada. */
export const NO_ROW_LIMIT = "18446744073709551615";

/**
 * Lo primero que se le pregunta a una conexión nueva. Antes se quita el tope de filas global que
 * pueda traer el servidor: recortaría sin avisar el catálogo y los permisos.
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
