/**
 * Lo que la pantalla de recursos (ADR 0091) hace con lo que responden las rutas: traduce un error
 * a una clave de `resources.errors`. Sale de lo mismo que la carga de un archivo, con los motivos
 * que son de un recurso y las clases de error que le importan a quien administra una API
 * (credencial rechazada, sin permiso). No importa nada del servidor.
 */
import type { LoadEvent } from "./file-api";
import { type FileProblem, fileProblemOf } from "./file-upload";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Los motivos de una tabla que no se puede refrescar o de lo anotado que ya no se lee. */
const UNREADABLE = new Set([
  "unreadable_resource_load",
  "newer_version",
  "missing_version",
  "upgrade_failed",
]);

const SOURCE_CLASSES = new Set([
  "configuration",
  "authentication",
  "permission",
  "limit_exceeded",
  "timeout",
  "unavailable",
]);

function sourceProblem(errorClass: string, detail?: string): FileProblem {
  return {
    key: SOURCE_CLASSES.has(errorClass) ? `source.${errorClass}` : "source.other",
    values: {},
    ...(detail ? { detail } : {}),
  };
}

/** El problema de una respuesta de error de la API (`{ error: { code, details } }`). */
export function resourceProblemOf(body: unknown, context: { maxRows?: number } = {}): FileProblem {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  const details = error !== null && isRecord(error.details) ? error.details : {};
  const reason = typeof details.reason === "string" ? details.reason : null;
  if (error?.code === "validation_failed") {
    if (reason === "not_refreshable" || reason === "not_a_resource_source") {
      return { key: reason, values: {} };
    }
    if (reason !== null && UNREADABLE.has(reason)) {
      return { key: "unreadable_resource_load", values: {} };
    }
    const problems = Array.isArray(details.problems) ? details.problems : [];
    const first = problems.find(isRecord);
    // Las opciones no calzan con los campos del conector (el nombre de la tabla es otra cosa).
    if (reason === "invalid_fields" && first !== undefined && first.field !== "table") {
      return { key: "invalid_options", values: {} };
    }
    // Las opciones calzan con el conector, pero no se pueden anotar para refrescar después (un
    // valor más largo de lo que guarda el documento `resource-load`).
    if (details.kind === "resource-load") return { key: "invalid_options", values: {} };
  }
  // Otra carga tomó la tabla entre que el refresco leyó cómo cargarla y que la fue a tomar.
  if (error?.code === "conflict" && reason === "changed") return { key: "changed", values: {} };
  // Una conversión del conector que falla es un error del conector (`internal`), no de lo escrito.
  if (error?.code === "internal" && reason === "upgrade_failed") {
    return { key: "unreadable_resource_load", values: {} };
  }
  if (error?.code === "source_error") {
    // La vista previa manda además lo que dijo el conector: dónde está la falla.
    const source = isRecord(body) && isRecord(body.source) ? body.source : null;
    return sourceProblem(
      typeof details.errorClass === "string" ? details.errorClass : "other",
      typeof source?.sourceMessage === "string" ? source.sourceMessage : undefined,
    );
  }
  return fileProblemOf(body, context);
}

/** El problema de una carga o un refresco que terminó con un error (la última línea). */
export function resourceLoadProblemOf(
  event: Extract<LoadEvent, { type: "error" }>,
  context: { maxRows?: number } = {},
): FileProblem {
  if (event.source) return sourceProblem(event.source.errorClass, event.source.sourceMessage);
  return resourceProblemOf({ error: event.error }, context);
}

/** Lo que `runLoad` necesita para traducir lo que sale mal en una carga de recurso. */
export const RESOURCE_PROBLEMS = { ofBody: resourceProblemOf, ofEvent: resourceLoadProblemOf };
