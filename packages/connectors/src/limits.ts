/**
 * The check of the limits a connector receives, which the contract does before calling it (ADR
 * 0106): those of an execution (`ExecutionLimits`) and the resource cap of a catalog
 * (`IntrospectRequest.maxResources`).
 *
 * A limit is a finite number greater than 0. A `NaN`, an infinity, a 0, a negative or something
 * that is not a number is not a limit: compared with anything it gives false, and a connector that
 * asks "did I go over?" keeps reading without a cap (ADR 0072, revision). That is why it never
 * reaches the connector: `checkConnector` checks each request with limits and, if any is not one,
 * fails without calling it.
 */
import { AppError } from "@mixto/core";
import type { ExecutionLimits, IntrospectRequest } from "./connector";

/** The limits of `ExecutionLimits`, in the order they are checked. */
export const EXECUTION_LIMIT_KEYS = [
  "maxRows",
  "maxBatchRows",
  "timeoutMs",
  "maxBytesRead",
] as const;
export type ExecutionLimitKey = (typeof EXECUTION_LIMIT_KEYS)[number];

/** The only one that can be missing: without it, the source has no cap of bytes read. */
const OPTIONAL_LIMITS: ReadonlySet<ExecutionLimitKey> = new Set(["maxBytesRead"]);

/**
 * Why a limit does not hold:
 * - `missing`: it is missing (or the whole `limits` object is missing).
 * - `not_an_object`: `limits` is not an object.
 * - `not_a_number`: it is not a number (a text, `null`, a `bigint`...).
 * - `nan`: it is `NaN`.
 * - `infinite`: it is infinite, positive or negative.
 * - `not_positive`: it is 0 or negative.
 */
export const LIMIT_PROBLEMS = [
  "missing",
  "not_an_object",
  "not_a_number",
  "nan",
  "infinite",
  "not_positive",
] as const;
export type LimitProblem = (typeof LIMIT_PROBLEMS)[number];

export interface LimitIssue {
  /**
   * The limit with a problem: one of `ExecutionLimits`, `limits` if the problem is the whole
   * object, or `maxResources` in a catalog request.
   */
  readonly limit: ExecutionLimitKey | "limits" | "maxResources";
  readonly problem: LimitProblem;
  /**
   * What it is, in a few words and in English, like the rest of the errors. Without repeating a
   * text.
   */
  readonly said: string;
}

export type LimitsResult =
  | { readonly ok: true; readonly limits: ExecutionLimits }
  | { readonly ok: false; readonly issues: readonly LimitIssue[] };

/**
 * What something that is not a number is, without repeating it: a text could be long or bring anything.
 */
function kindOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "a list";
  switch (typeof value) {
    case "string":
      return "a string";
    case "boolean":
      return "a boolean";
    case "bigint":
      return "a bigint";
    case "function":
      return "a function";
    case "symbol":
      return "a symbol";
    default:
      return "an object";
  }
}

/** The problem of a value that says it is a limit, or `null` if it is a finite number above 0. */
function issueOf(value: unknown): Pick<LimitIssue, "problem" | "said"> | null {
  if (typeof value !== "number") {
    return { problem: "not_a_number", said: `is ${kindOf(value)}, not a number` };
  }
  if (Number.isNaN(value)) return { problem: "nan", said: "is NaN" };
  if (!Number.isFinite(value)) return { problem: "infinite", said: `is ${String(value)}` };
  // `-0 > 0` is false: a signed 0 also stays out.
  if (!(value > 0)) return { problem: "not_positive", said: `is ${String(value)}` };
  return null;
}

/**
 * Checks the limits of an execution without throwing. If they hold, returns a new frozen copy with
 * only the contract limits: what was checked is exactly what arrives, even if the caller's object
 * changes later or reads differently the second time.
 */
export function parseExecutionLimits(input: unknown): LimitsResult {
  if (input === undefined || input === null) {
    return { ok: false, issues: [{ limit: "limits", problem: "missing", said: "is missing" }] };
  }
  if (typeof input !== "object" || Array.isArray(input)) {
    return {
      ok: false,
      issues: [{ limit: "limits", problem: "not_an_object", said: `is ${kindOf(input)}` }],
    };
  }
  const issues: LimitIssue[] = [];
  /** The limit, if it holds. If not, notes why and returns nothing. */
  const take = (key: ExecutionLimitKey): number | undefined => {
    // Each limit is read only once: a value that changes between reads does not slip in.
    const value: unknown = Reflect.get(input, key);
    if (value === undefined) {
      if (!OPTIONAL_LIMITS.has(key)) {
        issues.push({ limit: key, problem: "missing", said: "is missing" });
      }
      return undefined;
    }
    const issue = issueOf(value);
    if (issue !== null || typeof value !== "number") {
      issues.push({
        limit: key,
        ...(issue ?? { problem: "not_a_number", said: "is not a number" }),
      });
      return undefined;
    }
    return value;
  };
  const maxRows = take("maxRows");
  const maxBatchRows = take("maxBatchRows");
  const timeoutMs = take("timeoutMs");
  const maxBytesRead = take("maxBytesRead");
  // A required one that is missing was already noted in `take`.
  if (
    issues.length > 0 ||
    maxRows === undefined ||
    maxBatchRows === undefined ||
    timeoutMs === undefined
  ) {
    return { ok: false, issues };
  }
  const limits: ExecutionLimits = Object.freeze({
    maxRows,
    maxBatchRows,
    timeoutMs,
    ...(maxBytesRead === undefined ? {} : { maxBytesRead }),
  });
  return { ok: true, limits };
}

/** Where it was checked: for the message and details of the error. */
export interface LimitsCheckedAt {
  readonly connector: string;
  readonly method: string;
}

/**
 * The error of limits that do not hold: it names each one with its problem. It is an internal
 * error: the caller of the connector is the platform, which builds the limits, and a limit that is
 * not a number is a failure of its own, never of the person who asked for the query. It carries
 * nothing of the connection or the request: only the connector, the method and the name of each
 * limit.
 */
function limitsError(issues: readonly LimitIssue[], where: LimitsCheckedAt): AppError {
  const said = issues.map((issue) => `${issue.limit} ${issue.said}`).join(", ");
  return new AppError(
    "internal",
    `Invalid limits for "${where.method}" of connector "${where.connector}": ${said}. Every limit must be a finite number above 0`,
    {
      details: {
        reason: "invalid_limits",
        connector: where.connector,
        method: where.method,
        problems: issues.map(({ limit, problem }) => ({ limit, problem })),
      },
    },
  );
}

/** Like `parseExecutionLimits`, but throws an error that names each limit with its problem. */
export function assertExecutionLimits(input: unknown, where: LimitsCheckedAt): ExecutionLimits {
  const result = parseExecutionLimits(input);
  if (result.ok) return result.limits;
  throw limitsError(result.issues, where);
}

/**
 * The resource cap of a catalog request, with the same rule: a finite number greater than 0.
 * Without it, or with something that is not a request, it is missing. It throws the same error as
 * the limits of an execution.
 */
export function assertMaxResources(request: unknown, where: LimitsCheckedAt): number {
  const value: unknown =
    request !== null && typeof request === "object"
      ? Reflect.get(request, "maxResources")
      : undefined;
  if (value === undefined) {
    throw limitsError([{ limit: "maxResources", problem: "missing", said: "is missing" }], where);
  }
  const issue = issueOf(value);
  if (issue !== null || typeof value !== "number") {
    const found = issue ?? { problem: "not_a_number", said: "is not a number" };
    throw limitsError([{ limit: "maxResources", ...found }], where);
  }
  return value satisfies IntrospectRequest["maxResources"];
}
