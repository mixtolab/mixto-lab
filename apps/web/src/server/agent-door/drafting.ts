/**
 * Lo que comparten las herramientas de borrador de página (F2b tarea 7): cómo se llega a los
 * servicios de páginas, la forma de lo que falta para publicar y cómo se le cuenta a un agente lo
 * que salió mal. Una herramienta no importa a otra, así que lo común vive aquí.
 *
 * Guardar un borrador es guardar una versión de la página sin publicarla: ninguna de estas
 * herramientas publica, borra ni renombra, y todas pasan por los mismos servicios que las rutas de
 * la app, con sus permisos y sus revisiones.
 */
import { type DocumentProblem, isAppError, type PageChangeProblem } from "@mixto/core";
import { openValue, type ToolLimits, toolError } from "@mixto/tools";
import { z } from "zod";
import { pageDepsFor } from "../page-api";
import type { PageCheck, PageDeps } from "../pages";
import type { AgentToolServices } from "./services";

/**
 * Lo que dura una escritura: la revisión espera un hilo (ADR 0177) y guardar toma un candado. Cabe
 * un documento de página entero (`PAGE_MAX_BYTES`) y algo más, que es lo que acepta la entrada.
 */
export const DRAFT_LIMITS: ToolLimits = {
  timeoutMs: 60_000,
  perMinute: 60,
  maxInputBytes: 1_200_000,
  maxReplyBytes: 200_000,
  maxItems: null,
};

/** Los servicios de páginas con lo que la puerta ya tiene. */
export const pageDeps = (services: AgentToolServices): PageDeps => pageDepsFor(services);

/** Un problema con su ruta, como lo lee un agente. Los parámetros son datos del documento. */
export const problemOutput = z.strictObject({
  path: z.string().describe("Where the problem is, as a JSON Pointer (RFC 6901)."),
  reason: z.string().describe("A code that says what is wrong."),
  params: openValue("Details of the problem. They depend on the reason."),
});

/** Lo que dice la revisión de una página, igual en las tres herramientas. */
export const checkOutput = z.strictObject({
  publishable: z
    .boolean()
    .describe("True when a person could publish this version as it is. Nothing here publishes it."),
  problems: z
    .array(problemOutput)
    .describe(
      "What stops a person from publishing it: a missing dataset, a widget type that is not installed.",
    ),
  warnings: z.array(problemOutput).describe("Things worth fixing that do not stop publishing."),
});

type Problem = Pick<DocumentProblem<string>, "path" | "reason" | "params">;

/** Lo que la revisión de una página dice, con lo que cabe en una respuesta. */
export function checkReply(check: PageCheck) {
  const take = (problems: readonly Problem[]) =>
    problems.map(({ path, reason, params }) => ({ path, reason, params }));
  return {
    publishable: check.publishable,
    problems: take(check.problems),
    warnings: take(check.warnings),
  };
}

/**
 * Los problemas de un cambio, con una sola forma de ruta. Los de una operación llevan la ruta
 * dentro de la operación, así que se les antepone su lugar en la lista; los de la página llevan la
 * del documento que resultaría, y el `id` del widget si cae dentro de uno.
 */
export function changeProblems(problems: readonly PageChangeProblem[]): Problem[] {
  return problems.map((problem) => {
    const { scope, operation, path, reason, params, widget } = problem;
    return {
      path: scope === "operation" && operation !== null ? `/operations/${operation}${path}` : path,
      reason,
      params: { ...params, scope, ...(widget === undefined ? {} : { widget }) },
    };
  });
}

/** La razón que un servicio puso en un error, si puso alguna. */
export function reasonOf(error: unknown): string | null {
  if (!isAppError(error)) return null;
  const { reason } = error.details;
  return typeof reason === "string" ? reason : null;
}

/**
 * Un documento que no se puede guardar, dicho para que el agente lo corrija: el servicio da los
 * problemas con su ruta, y aquí se les suma qué hacer. Lo que no es eso sigue su camino.
 */
export function explainInvalidPage(error: unknown): unknown {
  if (!isAppError(error) || reasonOf(error) !== "invalid_page") return error;
  const { problems } = error.details;
  return toolError("validation_failed", "The page document is not valid and nothing was saved", {
    reason: "invalid_page",
    hint: "Fix each problem at its path and send the document again. validate_page checks it without saving; get_page_schema says what is accepted.",
    ...(Array.isArray(problems) ? { problems: problems as DocumentProblem<string>[] } : {}),
  });
}

/** Que la página cambió desde lo que el agente leyó: no se guardó nada. */
export function staleError(latest: number | null) {
  return toolError("conflict", "The page changed since the version you read", {
    reason: "stale_page",
    hint: `Nothing was saved. Call get_page again${latest === null ? "" : ` (its last version is number ${latest})`}, apply your change to what is there and send it with that version number as base.`,
  });
}

const LETTERS = /[^a-z0-9]+/g;

/**
 * Una dirección corta para una página, sacada de su nombre: sin tildes ni mayúsculas, con guiones.
 * Sin letras ni cifras que aprovechar, `page`. Nunca es única: quien la usa prueba con un número.
 */
export function slugFrom(name: string, maxLength: number): string {
  const folded = name
    .normalize("NFD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase()
    .replace(LETTERS, "-")
    .replace(/^-+|-+$/g, "");
  const cut = folded.slice(0, maxLength).replace(/-+$/g, "");
  return cut === "" ? "page" : cut;
}
