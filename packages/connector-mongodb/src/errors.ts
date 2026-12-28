/**
 * Lleva lo que falla en el controlador de MongoDB a las clases de error del contrato.
 *
 * El mensaje fijo es nuestro y no repite nada de lo que se le mandó a la fuente. El original va
 * aparte (`sourceMessage`) y solo lo ve quien administra la conexión.
 */
import { SourceError, type SourceErrorClass } from "@mixto/connectors";
import {
  MongoCompatibilityError,
  MongoNetworkTimeoutError,
  MongoServerError,
  type MongoServerSelectionError,
} from "mongodb";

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
const TOO_SLOW: Classified = { errorClass: "timeout", message: "The source took too long" };
const NO_RESOURCE: Classified = {
  errorClass: "limit_exceeded",
  message: "The source ran out of a resource",
};
const NOT_AVAILABLE: Classified = {
  errorClass: "unavailable",
  message: "The source is not available",
};
const INTERRUPTED: Classified = {
  errorClass: "unavailable",
  message: "The source could not finish the read",
};
const BAD_CERTIFICATE: Classified = {
  errorClass: "configuration",
  message: "The certificate of the server could not be verified",
};
const NOT_ENCRYPTED: Classified = {
  errorClass: "configuration",
  message: "The server does not support encryption",
};
const UNREACHABLE: Classified = {
  errorClass: "unavailable",
  message: "The server could not be reached",
};

/** Los números de error del servidor que no son un problema de lo que se pidió. */
const BY_CODE: ReadonlyMap<number, Classified> = new Map([
  // Credencial rechazada: el servidor y, con otro número, el servicio administrado.
  [18, REJECTED],
  [8000, REJECTED],
  [13, NOT_ALLOWED],
  // Su plazo.
  [50, TOO_SLOW],
  [262, TOO_SLOW],
  [146, NO_RESOURCE],
  [292, NO_RESOURCE],
  // Cortada o con el cursor perdido.
  [43, INTERRUPTED],
  [237, INTERRUPTED],
  [175, INTERRUPTED],
  [11601, INTERRUPTED],
  // Apagándose, o cambiando de servidor principal.
  [6, NOT_AVAILABLE],
  [7, NOT_AVAILABLE],
  [89, NOT_AVAILABLE],
  [91, NOT_AVAILABLE],
  [189, NOT_AVAILABLE],
  [9001, NOT_AVAILABLE],
  [10107, NOT_AVAILABLE],
  [11600, NOT_AVAILABLE],
  [11602, NOT_AVAILABLE],
  [13435, NOT_AVAILABLE],
  [13436, NOT_AVAILABLE],
]);

/** El número con que contestó el servidor, si fue él quien falló. */
export function serverCodeOf(error: unknown): number | undefined {
  if (!(error instanceof MongoServerError)) return undefined;
  return typeof error.code === "number" ? error.code : 0;
}

/** Los códigos de red y de cifrado del error y de lo que lo causó. */
function codesOf(error: unknown): string[] {
  const codes: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null && typeof current === "object"; depth += 1) {
    const code: unknown = Reflect.get(current, "code");
    if (typeof code === "string") codes.push(code);
    current = Reflect.get(current, "cause");
  }
  return codes;
}

/** El otro lado cerró la conexión sin decir por qué. */
export function wasCut(error: unknown): boolean {
  return codesOf(underlying(error)).some((code) => code === "ECONNRESET" || code === "EPIPE");
}

function classify(error: unknown): Classified {
  const code = serverCodeOf(error);
  if (code !== undefined) {
    return (
      BY_CODE.get(code) ?? {
        errorClass: "configuration",
        message: "The source could not run the read",
      }
    );
  }
  if (error instanceof MongoCompatibilityError) {
    return {
      errorClass: "configuration",
      message: "The version of the server is not supported",
    };
  }
  const codes = codesOf(error);
  if (codes.some((one) => /WRONG_VERSION_NUMBER|EPROTO|PACKET_LENGTH/.test(one))) {
    return NOT_ENCRYPTED;
  }
  if (codes.some((one) => /CERT|SELF_SIGNED|UNABLE_TO|ERR_TLS|ERR_SSL/.test(one))) {
    return BAD_CERTIFICATE;
  }
  if (error instanceof MongoNetworkTimeoutError || codes.includes("ETIMEDOUT")) {
    return { errorClass: "timeout", message: "The server did not answer in time" };
  }
  if (codes.some((one) => /^(ECONN|ENOTFOUND|EAI_|EHOST|ENET|EPIPE|EADDR)/.test(one))) {
    return UNREACHABLE;
  }
  return NOT_AVAILABLE;
}

/** La falla de verdad detrás de «no hay ningún servidor». */
function underlying(error: unknown): unknown {
  const reason: unknown =
    error instanceof Error && error.name === "MongoServerSelectionError"
      ? (error as MongoServerSelectionError).reason
      : undefined;
  if (reason === undefined || !(reason instanceof Object)) return error;
  const servers: unknown = Reflect.get(reason, "servers");
  if (!(servers instanceof Map)) return error;
  for (const server of servers.values()) {
    const cause: unknown = Reflect.get(server, "error");
    if (cause instanceof Error) return cause;
  }
  return error;
}

/**
 * Convierte cualquier falla en un error de la fuente. Lo que ya lo es pasa tal cual; lo que no se
 * reconoce se trata como una fuente que no está disponible, con el mensaje original aparte.
 */
export function toSourceError(error: unknown): SourceError {
  if (error instanceof SourceError) return error;
  const real = underlying(error);
  const { errorClass, message } = classify(real);
  // No se guarda el error original como causa: trae lo que se pidió y datos de la fuente.
  return new SourceError(errorClass, message, {
    sourceMessage: real instanceof Error ? real.message : "The source failed",
  });
}
