/**
 * What the resources screen (ADR 0091) does with what the routes answer: translates an error into a
 * `resources.errors` key. It comes from the same as the load of a file, with the reasons that
 * belong to a resource and the error classes that matter to whoever administers an API (credential
 * rejected, no permission). It imports nothing from the server.
 */
import type { LoadEvent } from "./file-api";
import { type FileProblem, fileProblemOf } from "./file-upload";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The reasons of a table that cannot be refreshed or of what was noted that can no longer be read.
 */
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

/** The problem of an API error response (`{ error: { code, details } }`). */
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
    // The options do not match the connector fields (the table name is another matter).
    if (reason === "invalid_fields" && first !== undefined && first.field !== "table") {
      return { key: "invalid_options", values: {} };
    }
    // The options match the connector, but cannot be noted to refresh later (a value longer than
    // what the `resource-load` document keeps).
    if (details.kind === "resource-load") return { key: "invalid_options", values: {} };
  }
  // Another load took the table between the refresh reading how to load it and going to take it.
  if (error?.code === "conflict" && reason === "changed") return { key: "changed", values: {} };
  // A connector conversion that fails is a connector error (`internal`), not of what was typed.
  if (error?.code === "internal" && reason === "upgrade_failed") {
    return { key: "unreadable_resource_load", values: {} };
  }
  if (error?.code === "source_error") {
    // The preview also sends what the connector said: where the failure is.
    const source = isRecord(body) && isRecord(body.source) ? body.source : null;
    return sourceProblem(
      typeof details.errorClass === "string" ? details.errorClass : "other",
      typeof source?.sourceMessage === "string" ? source.sourceMessage : undefined,
    );
  }
  return fileProblemOf(body, context);
}

/** The problem of a load or a refresh that ended with an error (the last line). */
export function resourceLoadProblemOf(
  event: Extract<LoadEvent, { type: "error" }>,
  context: { maxRows?: number } = {},
): FileProblem {
  if (event.source) return sourceProblem(event.source.errorClass, event.source.sourceMessage);
  return resourceProblemOf({ error: event.error }, context);
}

/** What `runLoad` needs to translate what goes wrong in a resource load. */
export const RESOURCE_PROBLEMS = { ofBody: resourceProblemOf, ofEvent: resourceLoadProblemOf };
