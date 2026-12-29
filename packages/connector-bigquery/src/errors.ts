/**
 * Carries what the warehouse API answers to the seven error classes of the contract.
 *
 * The fixed message is ours and repeats nothing of what was sent to the source: not the query, not
 * names, not values. The original message of the source goes apart (`sourceMessage`) and only
 * whoever administers the connection sees it. A cause is never stored: what the source response
 * brings may name tables or repeat the query.
 */
import { SourceError, type SourceErrorClass } from "@mixto/connectors";

/** The errors born from a response of the source and not from the network. */
const ANSWERED = new WeakSet<object>();

/**
 * True if the error is a response of the source: it was reached and it was the one that said no.
 * The connection test uses it to know up to which step it got.
 */
export function answeredBySource(error: unknown): boolean {
  return error !== null && typeof error === "object" && ANSWERED.has(error);
}

/** What is being requested: it changes what a "does not exist" means. */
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

/** What counts of an error response: the status, the reason and the source text. */
export interface SourceFailure {
  readonly status: number;
  readonly reason: string;
  readonly message: string;
}

/**
 * The class of a failure. First the reason the source gives, and if it does not know it, the
 * status.
 */
export function classify(failure: SourceFailure, kind: RequestKind): SourceErrorClass {
  const reason = failure.reason.toLowerCase();
  if (reason.includes("timeout")) return "timeout";
  if (LIMIT_REASONS.has(reason)) return "limit_exceeded";
  if (UNAVAILABLE_REASONS.has(reason)) return "unavailable";
  if (PERMISSION_REASONS.has(reason)) return "permission";
  if (CONFIGURATION_REASONS.has(reason)) return "configuration";
  if (reason === "autherror") return "authentication";
  if (reason === "notfound" || failure.status === 404) {
    // In a query, a table or a dataset that does not exist is an error of the query, and a project
    // that does not exist is of how the connection was set up. The beginning of the message is
    // looked at: a table called `Project` is not a project. In the catalog, everything that does
    // not exist is of the connection.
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

/** An error of the source built from a response of its own. */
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
