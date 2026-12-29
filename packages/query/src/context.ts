/**
 * Context variables: data of whoever asks and of their workspace that the query can use, like
 * `{{user.email}}`. The server always sets them, never the browser: one filters by person with
 * them, and that is why they go into the cache key.
 *
 * - `user.email`: the email of whoever asks (text).
 * - `user.groups`: the names of their groups in the workspace (list of texts, in order).
 * - `workspace.timezone`: the workspace's time zone (IANA text).
 * - `now`: the instant of the query, in UTC and to the second.
 */
import type { CommonValue, ParamType } from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { calendarDateIn } from "./dates";

export const CONTEXT_VARIABLES = [
  "user.email",
  "user.groups",
  "workspace.timezone",
  "now",
] as const;
export type ContextVariable = (typeof CONTEXT_VARIABLES)[number];

export function isContextVariable(value: unknown): value is ContextVariable {
  return typeof value === "string" && (CONTEXT_VARIABLES as readonly string[]).includes(value);
}

/** The first segments a parameter cannot use: they belong to the context variables. */
export const RESERVED_NAMES = ["user", "workspace", "now"] as const;

/**
 * The first position of a null character or of a loose half of a Unicode pair, or -1. A null
 * character cuts the text in some sources, and a broken text cannot be sent as is.
 */
export function brokenTextAt(text: string): number {
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code === 0) return at;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(at + 1);
      if (next >= 0xdc00 && next <= 0xdfff) at += 1;
      else return at;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return at;
    }
  }
  return -1;
}

/** What the server knows of whoever asks. It is built on the server for each query. */
export interface QueryContext {
  readonly user: {
    readonly email: string;
    /** Names of their groups in the workspace. */
    readonly groups: readonly string[];
  };
  readonly workspace: {
    /** IANA time zone of the workspace. It decides which day is today. */
    readonly timezone: string;
    /** First day of the week: 1 Monday ... 7 Sunday. */
    readonly weekStart: number;
  };
  /** The instant of the query. */
  readonly now: Date;
}

/** A value with its type, ready to travel as a parameter (without the name the engine sets). */
export type TypedValue = {
  [T in ParamType]: { readonly type: T; readonly value: CommonValue<T> };
}[ParamType];

/** The instant without fraction of a second, in UTC, in the form of the `datetime` type. */
function instantText(now: Date): string {
  if (Number.isNaN(now.getTime())) {
    throw new AppError("internal", "The query context has an invalid instant");
  }
  return `${now.toISOString().slice(0, 19)}Z`;
}

function sameOrder(groups: readonly string[]): string[] {
  // The order of the groups says nothing: ordered, the same person always gives the same.
  return [...new Set(groups)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * The values of a context variable. `user.groups` is a list: it may bring several values or none.
 */
export function contextValues(variable: ContextVariable, context: QueryContext): TypedValue[] {
  switch (variable) {
    case "user.email":
      return [{ type: "text", value: context.user.email }];
    case "user.groups":
      return sameOrder(context.user.groups).map((group) => ({ type: "text", value: group }));
    case "workspace.timezone":
      return [{ type: "text", value: context.workspace.timezone }];
    case "now":
      return [{ type: "datetime", value: instantText(context.now) }];
  }
}

/** Checks the context before using it: a badly built context is a server error. */
export function assertQueryContext(context: QueryContext): void {
  const { user, workspace } = context;
  const ok =
    typeof user.email === "string" &&
    Array.isArray(user.groups) &&
    user.groups.every((group) => typeof group === "string") &&
    Number.isInteger(workspace.weekStart) &&
    workspace.weekStart >= 1 &&
    workspace.weekStart <= 7 &&
    context.now instanceof Date &&
    !Number.isNaN(context.now.getTime());
  if (!ok) throw new AppError("internal", "The query context is incomplete");
  // A zone that does not exist fails here, before touching the source.
  calendarDateIn(workspace.timezone, context.now);
}

/** Which day is today for this context. */
export function todayOf(context: QueryContext): string {
  return calendarDateIn(context.workspace.timezone, context.now);
}
