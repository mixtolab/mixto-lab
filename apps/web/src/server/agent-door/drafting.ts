/**
 * What the page draft tools share (F2b task 7): how the page services are reached, the shape of
 * what is missing to publish and how an agent is told what went wrong. A tool does not import
 * another, so what is common lives here.
 *
 * Saving a draft is saving a version of the page without publishing it: none of these tools
 * publishes, deletes or renames, and all go through the same services as the app routes, with their
 * permissions and their checks.
 */
import { type DocumentProblem, isAppError, jsonPointer, type PageChangeProblem } from "@mixto/core";
import { openValue, type ToolLimits, toolError } from "@mixto/tools";
import { z } from "zod";
import { pageDepsFor } from "../page-api";
import type { PageCheck, PageDeps } from "../pages";
import type { AgentToolServices } from "./services";

/**
 * How long a write lasts: the check waits for a thread (ADR 0177) and saving takes a lock. A whole
 * page document fits (`PAGE_MAX_BYTES`) and something more, which is what the input accepts.
 */
export const DRAFT_LIMITS: ToolLimits = {
  timeoutMs: 60_000,
  perMinute: 60,
  maxInputBytes: 1_200_000,
  maxReplyBytes: 200_000,
  maxItems: null,
};

/** The page services with what the door already has. */
export const pageDeps = (services: AgentToolServices): PageDeps => pageDepsFor(services);

/** A problem with its path, as an agent reads it. The parameters are document data. */
export const problemOutput = z.strictObject({
  path: z.string().describe("Where the problem is, as a JSON Pointer (RFC 6901)."),
  reason: z.string().describe("A code that says what is wrong."),
  params: openValue("Details of the problem. They depend on the reason."),
});

/** What the check of a page says, the same in the three tools. */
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

/** What the check of a page says, with what fits in an answer. */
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
 * The problems of a change, with a single path shape. Those of an operation carry the path inside
 * the operation, so their place in the list is put before them; those of the page carry that of the
 * document that would result, and the widget `id` if it falls inside one.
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

/** The reason a service put in an error, if it put any. */
export function reasonOf(error: unknown): string | null {
  if (!isAppError(error)) return null;
  const { reason } = error.details;
  return typeof reason === "string" ? reason : null;
}

/**
 * A document that cannot be saved, said so that the agent corrects it: the service gives the
 * problems with their path, and here what to do is added to them. What is not that goes its way.
 */
export function explainInvalidPage(error: unknown): unknown {
  if (!isAppError(error) || reasonOf(error) !== "invalid_page") return explainInvalidFields(error);
  const { problems } = error.details;
  return toolError("validation_failed", "The page document is not valid and nothing was saved", {
    reason: "invalid_page",
    hint: "Fix each problem at its path and send the document again. validate_page checks it without saving; get_page_schema says what is accepted.",
    ...(Array.isArray(problems) ? { problems: problems as DocumentProblem<string>[] } : {}),
  });
}

/**
 * What the page service says of the name, folder or note, with the field as a path: a reply only
 * carries problems that have one.
 */
export function explainInvalidFields(error: unknown): unknown {
  if (!isAppError(error) || reasonOf(error) !== "invalid_fields") return error;
  const { problems } = error.details;
  return toolError("validation_failed", "A field of the page is not valid and nothing was saved", {
    reason: "invalid_fields",
    hint: "Fix each field listed in problems and call the tool again.",
    problems: (Array.isArray(problems)
      ? (problems as { field: string; problem: string }[])
      : []
    ).map(({ field, problem }) => ({ path: jsonPointer([field]), reason: problem, params: {} })),
  });
}

/** That the page changed from what the agent read: nothing was saved. */
export function staleError(latest: number | null) {
  return toolError("conflict", "The page changed since the version you read", {
    reason: "stale_page",
    hint: `Nothing was saved. Call get_page again${latest === null ? "" : ` (its last version is number ${latest})`}, apply your change to what is there and send it with that version number as base.`,
  });
}
