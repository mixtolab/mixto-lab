/**
 * Lleva lo que falla en la librería de MySQL a las siete clases de error del contrato.
 *
 * El mensaje fijo es nuestro y no repite nada de lo que se le mandó a la fuente: ni la consulta,
 * ni nombres, ni valores. El mensaje original de la fuente va aparte (`sourceMessage`) y solo lo
 * ve quien administra la conexión.
 */
import { isSourceError, SourceError, type SourceErrorClass } from "@mixto/connectors";

function read(error: unknown, key: string): unknown {
  return error !== null && typeof error === "object" ? Reflect.get(error, key) : undefined;
}

/** El número de error del servidor, si el error es una respuesta suya (trae `sqlState`). */
export function serverErrorOf(error: unknown): { errno: number; sqlState: string } | undefined {
  const errno = read(error, "errno");
  const sqlState = read(error, "sqlState");
  return typeof errno === "number" && typeof sqlState === "string" && sqlState !== ""
    ? { errno, sqlState }
    : undefined;
}

interface Classified {
  readonly errorClass: SourceErrorClass;
  readonly message: string;
}

const REJECTED: Classified = {
  errorClass: "authentication",
  message: "The server rejected the credential",
};
const NOT_ALLOWED: Classified = {
  errorClass: "permission",
  message: "The credential is not allowed to read that",
};
const READ_ONLY: Classified = { errorClass: "permission", message: "The session is read-only" };
const TOO_SLOW: Classified = { errorClass: "timeout", message: "The source took too long" };
const NO_RESOURCE: Classified = {
  errorClass: "limit_exceeded",
  message: "The source ran out of a resource",
};
const NOT_AVAILABLE: Classified = {
  errorClass: "unavailable",
  message: "The source is not available",
};
const BAD_QUERY: Classified = {
  errorClass: "syntax",
  message: "The source could not run the query",
};

/** Los números de error del servidor que no son un problema de la consulta. */
const BY_ERRNO: ReadonlyMap<number, Classified> = new Map([
  // Acceso denegado (también con autenticación por el sistema) y contraseña vencida.
  [1045, REJECTED],
  [1698, REJECTED],
  [1820, REJECTED],
  [1862, REJECTED],
  // La base, la tabla, la columna, un privilegio o una rutina no permitida; y un equipo que no
  // puede conectarse.
  [1044, NOT_ALLOWED],
  [1130, NOT_ALLOWED],
  [1142, NOT_ALLOWED],
  [1143, NOT_ALLOWED],
  [1227, NOT_ALLOWED],
  [1370, NOT_ALLOWED],
  // Escribir en una transacción de solo lectura, o en un servidor que no escribe.
  [1290, READ_ONLY],
  [1792, READ_ONLY],
  [1836, READ_ONLY],
  [1049, { errorClass: "configuration", message: "The database does not exist" }],
  // Cortado por su plazo (MySQL, MariaDB) o por un pedido de corte.
  [1317, TOO_SLOW],
  [1969, TOO_SLOW],
  [3024, TOO_SLOW],
  // Demasiadas conexiones, sin memoria o sin disco.
  [1021, NO_RESOURCE],
  [1037, NO_RESOURCE],
  [1038, NO_RESOURCE],
  [1040, NO_RESOURCE],
  [1041, NO_RESOURCE],
  [1114, NO_RESOURCE],
  [1203, NO_RESOURCE],
  [1226, NO_RESOURCE],
  // Apagándose, o un bloqueo que no dejó terminar.
  [1053, NOT_AVAILABLE],
  [1205, { errorClass: "unavailable", message: "The source could not finish the query" }],
  [1213, { errorClass: "unavailable", message: "The source could not finish the query" }],
]);

function byServerError(errno: number, sqlState: string): Classified {
  const known = BY_ERRNO.get(errno);
  if (known) return known;
  if (sqlState.startsWith("08") || sqlState.startsWith("40")) return NOT_AVAILABLE;
  // Lo demás que contesta el servidor es algo que no pudo hacer con la consulta (mal escrita, un
  // dato que no calza, una función que no admite esos tipos).
  return BAD_QUERY;
}

function byClientError(error: unknown, text: string): Classified | undefined {
  const code = read(error, "code");
  if (code === "HANDSHAKE_NO_SSL_SUPPORT") {
    return { errorClass: "configuration", message: "The server does not support encryption" };
  }
  if (code === "HANDSHAKE_SSL_ERROR") {
    return {
      errorClass: "configuration",
      message: "The certificate of the server could not be verified",
    };
  }
  if (code === "AUTH_SWITCH_PLUGIN_ERROR" || /mysql_clear_password/.test(text)) {
    return {
      errorClass: "configuration",
      message: "The server asks for a way of signing in that is not supported",
    };
  }
  if (code === "ETIMEDOUT" || code === "PROTOCOL_SEQUENCE_TIMEOUT") {
    return { errorClass: "timeout", message: "The server did not answer in time" };
  }
  if (
    typeof code === "string" &&
    /^(ECONN|ENOTFOUND|EAI_|EHOSTUNREACH|ENETUNREACH|EPIPE)/.test(code)
  ) {
    return { errorClass: "unavailable", message: "The server could not be reached" };
  }
  if (code === "PROTOCOL_CONNECTION_LOST" || /closed state|connection lost/i.test(text)) {
    return { errorClass: "unavailable", message: "The connection to the server was lost" };
  }
  return undefined;
}

/** Los errores que nacieron de una respuesta del servidor, y no de la red ni de la librería. */
const FROM_SERVER = new WeakSet<object>();

/**
 * Convierte cualquier falla en un error de la fuente. Lo que ya lo es pasa tal cual; lo que no
 * se reconoce se trata como una fuente que no está disponible, con el mensaje original aparte.
 */
export function toSourceError(error: unknown): SourceError {
  if (isSourceError(error) && error instanceof SourceError) return error;
  const text = error instanceof Error ? error.message : "The source failed";
  const server = serverErrorOf(error);
  const found = server ? byServerError(server.errno, server.sqlState) : byClientError(error, text);
  const { errorClass, message } = found ?? {
    errorClass: "unavailable" as const,
    message: "The source failed",
  };
  // No se guarda el error original como causa: trae la consulta y datos de la fuente que nadie
  // debe arrastrar por el registro.
  const converted = new SourceError(errorClass, message, { sourceMessage: text });
  if (server) FROM_SERVER.add(converted);
  return converted;
}

/**
 * Cierto si el error es una respuesta del servidor: se llegó hasta él y fue él quien dijo que no.
 * La prueba de conexión lo usa para saber hasta qué paso se avanzó.
 */
export function answeredByServer(error: unknown): boolean {
  return error !== null && typeof error === "object" && FROM_SERVER.has(error);
}

export function lostConnection(): SourceError {
  return new SourceError("unavailable", "The connection to the server was lost");
}

export function timedOut(): SourceError {
  return new SourceError("timeout", "The source took too long");
}

/** La consulta no es una lectura: no se ejecuta. */
export function notARead(): SourceError {
  return new SourceError("permission", "The session is read-only", {
    sourceMessage: "Only a read can run here: select, with, show, describe, values or table",
  });
}
