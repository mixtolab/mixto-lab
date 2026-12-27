/**
 * Lleva lo que contesta la API de la bodega a las siete clases de error del contrato.
 *
 * El mensaje fijo es nuestro y no repite nada de lo que se le mandó a la fuente: ni la consulta,
 * ni nombres, ni valores. El mensaje original de la fuente va aparte (`sourceMessage`) y solo lo
 * ve quien administra la conexión. Nunca se guarda una causa: lo que trae la respuesta de la
 * fuente puede nombrar tablas o repetir la consulta.
 */
import { SourceError, type SourceErrorClass } from "@mixto/connectors";

/** Los errores que nacieron de una respuesta de la fuente y no de la red. */
const ANSWERED = new WeakSet<object>();

/**
 * Cierto si el error es una respuesta de la fuente: se llegó hasta ella y fue ella quien dijo
 * que no. La prueba de conexión lo usa para saber hasta qué paso se avanzó.
 */
export function answeredBySource(error: unknown): boolean {
  return error !== null && typeof error === "object" && ANSWERED.has(error);
}

/** Lo que se está pidiendo: cambia qué quiere decir un "no existe". */
export type RequestKind = "query" | "catalog" | "token";

const MESSAGES: Readonly<Record<SourceErrorClass, string>> = {
  configuration: "The connection settings do not match the source",
  authentication: "The source rejected the credential",
  permission: "The credential is not allowed to do that",
  syntax: "The source could not run the query",
  limit_exceeded: "The source stopped the work because of a limit",
  timeout: "The source took too long",
  unavailable: "The source failed",
};

export function fixedMessage(errorClass: SourceErrorClass): string {
  return MESSAGES[errorClass];
}

const LIMIT_REASONS = new Set([
  "quotaexceeded",
  "ratelimitexceeded",
  "bytesbilledlimitexceeded",
  "billingtierlimitexceeded",
  "resourcesexceeded",
  "responsetoolarge",
  "tabletoolarge",
]);
const SYNTAX_REASONS = new Set(["invalidquery", "invalid", "duplicate"]);
const UNAVAILABLE_REASONS = new Set([
  "backenderror",
  "internalerror",
  "jobbackenderror",
  "stopped",
  "serviceunavailable",
]);
const PERMISSION_REASONS = new Set(["accessdenied", "forbidden"]);
const CONFIGURATION_REASONS = new Set(["billingnotenabled", "invalidproject"]);

/** Lo que cuenta de una respuesta de error: el estado, el motivo y el texto de la fuente. */
export interface SourceFailure {
  readonly status: number;
  readonly reason: string;
  readonly message: string;
}

/** La clase de una falla. Primero el motivo que da la fuente, y si no lo conoce, el estado. */
export function classify(failure: SourceFailure, kind: RequestKind): SourceErrorClass {
  const reason = failure.reason.toLowerCase();
  if (reason.includes("timeout")) return "timeout";
  if (LIMIT_REASONS.has(reason)) return "limit_exceeded";
  if (UNAVAILABLE_REASONS.has(reason)) return "unavailable";
  if (PERMISSION_REASONS.has(reason)) return "permission";
  if (CONFIGURATION_REASONS.has(reason)) return "configuration";
  if (reason === "autherror") return "authentication";
  if (reason === "notfound" || failure.status === 404) {
    // En una consulta, una tabla o un conjunto de datos que no existe es un error de la
    // consulta, y un proyecto que no existe es de cómo se armó la conexión. Se mira el comienzo
    // del mensaje: una tabla que se llama `Project` no es un proyecto. En el catálogo, todo lo
    // que no existe es de la conexión.
    return kind === "query" && !/^Not found: Project\b/.test(failure.message)
      ? "syntax"
      : "configuration";
  }
  if (SYNTAX_REASONS.has(reason)) return "syntax";
  if (failure.status === 401) return "authentication";
  if (failure.status === 403) return "permission";
  if (failure.status === 408 || failure.status === 504) return "timeout";
  if (failure.status === 429) return "limit_exceeded";
  if (failure.status >= 500) return "unavailable";
  if (failure.status === 400) return kind === "token" ? "authentication" : "syntax";
  return "unavailable";
}

/** Un error de la fuente armado desde una respuesta suya. */
export function sourceErrorOf(
  failure: SourceFailure,
  kind: RequestKind,
  clean: (text: string) => string,
): SourceError {
  const errorClass = classify(failure, kind);
  const reason = failure.reason === "" ? "" : `${failure.reason}: `;
  const error = new SourceError(errorClass, fixedMessage(errorClass), {
    sourceMessage: clean(`${reason}${failure.message}`),
  });
  ANSWERED.add(error);
  return error;
}
