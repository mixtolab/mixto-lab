/**
 * Lleva lo que falla en la librería de Postgres a las siete clases de error del contrato.
 *
 * El mensaje fijo es nuestro y no repite nada de lo que se le mandó a la fuente: ni la consulta,
 * ni nombres, ni valores. El mensaje original de la fuente va aparte (`sourceMessage`) y solo lo
 * ve quien administra la conexión.
 */
import { isSourceError, SourceError, type SourceErrorClass } from "@mixto/connectors";

/** Un error que trae el servidor, con su código de cinco caracteres (SQLSTATE). */
export function sqlStateOf(error: unknown): string | undefined {
  if (error === null || typeof error !== "object") return undefined;
  const code: unknown = Reflect.get(error, "code");
  const severity: unknown = Reflect.get(error, "severity");
  // Un error del servidor trae su gravedad; los de red traen un código como `ECONNREFUSED`.
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) && typeof severity === "string"
    ? code
    : undefined;
}

function networkCodeOf(error: unknown): string | undefined {
  if (error === null || typeof error !== "object") return undefined;
  const code: unknown = Reflect.get(error, "code");
  return typeof code === "string" ? code : undefined;
}

const CERTIFICATE_CODES = new Set([
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_REVOKED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "HOSTNAME_MISMATCH",
]);

interface Classified {
  readonly errorClass: SourceErrorClass;
  readonly message: string;
}

function byStateCode(code: string): Classified {
  if (code === "28P01" || code === "28000") {
    return { errorClass: "authentication", message: "The server rejected the credential" };
  }
  if (code === "42501") {
    return { errorClass: "permission", message: "The credential is not allowed to read that" };
  }
  // 25006: escribir en una transacción de solo lectura. 25001: cambiarle el modo a la sesión.
  if (code === "25006" || code === "25001") {
    return { errorClass: "permission", message: "The session is read-only" };
  }
  if (code === "3D000") {
    return { errorClass: "configuration", message: "The database does not exist" };
  }
  if (code === "57014") {
    return { errorClass: "timeout", message: "The source took too long" };
  }
  if (code === "40001" || code === "40P01") {
    return { errorClass: "unavailable", message: "The source could not finish the query" };
  }
  if (code.startsWith("53") || code.startsWith("54")) {
    return { errorClass: "limit_exceeded", message: "The source ran out of a resource" };
  }
  if (code.startsWith("08") || code.startsWith("57P") || code.startsWith("58")) {
    return { errorClass: "unavailable", message: "The source is not available" };
  }
  // 42: sintaxis y reglas de acceso (también tabla o columna que no existe). 22: un dato que no
  // calza con su tipo. 2F, 0A, 44: lo que la fuente no entiende de la consulta.
  if (/^(42|22|2F|0A|44|26|34|3F)/.test(code)) {
    return { errorClass: "syntax", message: "The source could not run the query" };
  }
  return { errorClass: "unavailable", message: "The source failed" };
}

function byNetworkError(error: unknown, text: string): Classified | undefined {
  const code = networkCodeOf(error);
  if (code !== undefined && CERTIFICATE_CODES.has(code)) {
    return {
      errorClass: "configuration",
      message: "The certificate of the server could not be verified",
    };
  }
  if (/does not support SSL/i.test(text)) {
    return { errorClass: "configuration", message: "The server does not support encryption" };
  }
  if (/timeout expired|timed out/i.test(text) || code === "ETIMEDOUT") {
    return { errorClass: "timeout", message: "The server did not answer in time" };
  }
  if (
    code !== undefined &&
    /^(ECONN|ENOTFOUND|EAI_|EHOSTUNREACH|ENETUNREACH|EPIPE|ECONNRESET)/.test(code)
  ) {
    return { errorClass: "unavailable", message: "The server could not be reached" };
  }
  if (
    /terminated|ended|closed|not queryable|Client has encountered a connection error/i.test(text)
  ) {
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
  const state = sqlStateOf(error);
  const found = state !== undefined ? byStateCode(state) : byNetworkError(error, text);
  const { errorClass, message } = found ?? {
    errorClass: "unavailable" as const,
    message: "The source failed",
  };
  // No se guarda el error original como causa: un error del servidor trae campos con datos de
  // la fuente (el detalle de una fila, la consulta interna) que nadie debe arrastrar por el registro.
  const converted = new SourceError(errorClass, message, { sourceMessage: text });
  if (state !== undefined) FROM_SERVER.add(converted);
  return converted;
}

/**
 * Cierto si el error es una respuesta del servidor: se llegó hasta él y fue él quien dijo que no.
 * La prueba de conexión lo usa para saber hasta qué paso se avanzó.
 */
export function answeredByServer(error: unknown): boolean {
  return error !== null && typeof error === "object" && FROM_SERVER.has(error);
}
