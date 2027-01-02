/**
 * Declared parameters and their values. Whoever writes the query declares each parameter with its
 * type, whether it is required, its default value and its validation; whoever uses it (a page, the
 * editor, the agent) sends the values. Here those values are checked and left in the single shape
 * of their common type, ready to travel apart from the query text.
 *
 * The declaration is the one a dataset keeps, as the engine reads it: `QueryParameter`, from the
 * `dataset-definition` document of `@mixto/core` (F1 task 12), without what only the definition
 * says (the column of a range, ADR 0176). This package keeps no copy. What a plain schema does not
 * check of the declaration (repeated names, a minimum above the maximum) is checked on saving it.
 *
 * Rules of the values:
 * - A parameter that does not come takes its default value. One that comes as `null` is left
 *   without a value even if it has a default one: that way a page can remove a filter.
 * - A required parameter without a value, a value of another type or outside its validation cut the
 *   query with an error that names the parameter and the problem, never the value.
 * - A value that was not declared also cuts: nobody adds to a query what it did not ask for.
 * - An empty list is the same as no value.
 * - Relative dates are resolved with today in the workspace's time zone.
 */
import { type CommonValue, isCommonValue, type JsonValue, toCommonValue } from "@mixto/connectors";
import { AppError, isAppError, PAGE_RANGE_PRESETS, type QueryParameter } from "@mixto/core";
import {
  assertQueryContext,
  brokenTextAt,
  type QueryContext,
  type TypedValue,
  todayOf,
} from "./context";
import {
  type CalendarContext,
  isCalendarDate,
  type RangePreset,
  rangeLength,
  resolveDatePreset,
  resolveRangePreset,
} from "./dates";

// ── Caps ──────────────────────────────────────────────────────────────────────────────

/** Cap of elements of a list, when its declaration sets no smaller one. */
export const LIST_MAX_ITEMS = 100;
/** Cap of length of a text, when its declaration sets no smaller one. */
export const TEXT_MAX_LENGTH = 100_000;
/** How many problems the error of some values that do not serve names. */
export const PARAMETER_MAX_PROBLEMS = 20;

// ── The values already checked ───────────────────────────────────────────────────────────

/**
 * The value of a parameter, checked and in the shape of its common type:
 * - `scalar`: one value (text, number, yes or no, date, option).
 * - `list`: one or more values of the same type. In the query they go separated by commas.
 * - `range`: two dates, both included. In the query, `{{name.from}}` and `{{name.to}}`.
 */
export type ResolvedParameter =
  | { readonly kind: "scalar"; readonly value: TypedValue }
  | { readonly kind: "list"; readonly values: readonly TypedValue[] }
  | { readonly kind: "range"; readonly from: string; readonly to: string };

/** All the declared parameters, each with its value or `null` if it has none. */
export type ResolvedParameters = ReadonlyMap<string, ResolvedParameter | null>;

/**
 * Why a value does not serve. It goes in the error's `details.problems`, next to the parameter
 * name:
 * - `required`: it is required and has no value.
 * - `unknown_parameter`: it is not declared.
 * - `wrong_type`: it is not of the declared type, or does not have its shape (a date that does not
 *   exist).
 * - `invalid_text`: it brings a null character or broken Unicode text.
 * - `too_short`, `too_long`: the length of the text.
 * - `below_min`, `above_max`: the number or the date.
 * - `not_integer`: it has decimals and was declared integer.
 * - `invalid_range`: the range ends before starting.
 * - `range_too_long`: the range has more days than allowed.
 * - `too_many_items`: the list goes past its cap.
 * - `not_an_option`: it is not one of the options.
 * - `out_of_calendar`: a relative date falls outside years 0001 to 9999.
 */
export type ParameterProblemCode =
  | "required"
  | "unknown_parameter"
  | "wrong_type"
  | "invalid_text"
  | "too_short"
  | "too_long"
  | "below_min"
  | "above_max"
  | "not_integer"
  | "invalid_range"
  | "range_too_long"
  | "too_many_items"
  | "not_an_option"
  | "out_of_calendar";

export interface ParameterProblem {
  readonly parameter: string;
  readonly problem: ParameterProblemCode;
}

class Invalid {
  constructor(readonly problem: ParameterProblemCode) {}
}

const fail = (problem: ParameterProblemCode): never => {
  throw new Invalid(problem);
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

const own = (object: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(object, key) ? object[key] : undefined;

// ── Numbers ────────────────────────────────────────────────────────────────────────────

/**
 * A number in the shape of `decimal`, without extra zeros on the right, or null if it is not a
 * number. That way `12.5` and `12.50` are the same value and the same cache key. It never throws.
 */
function decimalOf(raw: unknown): string | null {
  if (typeof raw !== "number" && typeof raw !== "string") return null;
  if (typeof raw === "string" && (raw.trim() !== raw || raw === "")) return null;
  try {
    const decimal = toCommonValue("decimal", raw);
    if (decimal === null) return null;
    const trimmed = decimal.includes(".") ? decimal.replace(/\.?0+$/, "") : decimal;
    return trimmed === "-0" ? "0" : trimmed;
  } catch (error) {
    if (isAppError(error)) return null;
    throw error;
  }
}

/** Compares two numbers in the shape of `decimal`. */
export function compareDecimals(a: string, b: string): number {
  const negativeA = a.startsWith("-");
  const negativeB = b.startsWith("-");
  if (negativeA !== negativeB) return negativeA ? -1 : 1;
  const [wholeA = "", fractionA = ""] = (negativeA ? a.slice(1) : a).split(".");
  const [wholeB = "", fractionB = ""] = (negativeB ? b.slice(1) : b).split(".");
  let order = 0;
  if (wholeA.length !== wholeB.length) order = wholeA.length < wholeB.length ? -1 : 1;
  else if (wholeA !== wholeB) order = wholeA < wholeB ? -1 : 1;
  else {
    const width = Math.max(fractionA.length, fractionB.length);
    const padA = fractionA.padEnd(width, "0");
    const padB = fractionB.padEnd(width, "0");
    if (padA !== padB) order = padA < padB ? -1 : 1;
  }
  return negativeA ? -order : order;
}

function numberValue(
  raw: unknown,
  rules: { min: number | null; max: number | null; integer: boolean },
): TypedValue {
  const decimal = decimalOf(raw) ?? fail("wrong_type");
  const bound = (limit: number | null) => (limit === null ? null : decimalOf(limit));
  const min = bound(rules.min);
  const max = bound(rules.max);
  if (min !== null && compareDecimals(decimal, min) < 0) fail("below_min");
  if (max !== null && compareDecimals(decimal, max) > 0) fail("above_max");
  if (!rules.integer) return { type: "decimal", value: decimal };
  const [whole = "0", fraction = ""] = decimal.split(".");
  if (/[1-9]/.test(fraction)) fail("not_integer");
  return { type: "integer", value: toCommonValue("integer", whole) };
}

// ── Text ──────────────────────────────────────────────────────────────────────────────

function textValue(raw: unknown, minLength: number | null, maxLength: number | null): string {
  if (typeof raw !== "string") return fail("wrong_type");
  // A null character cuts the text in some sources, and broken Unicode text cannot be sent as is:
  // both are rejected before reaching the source.
  if (brokenTextAt(raw) !== -1) fail("invalid_text");
  const max = Math.min(maxLength ?? TEXT_MAX_LENGTH, TEXT_MAX_LENGTH);
  if (raw.length > max) fail("too_long");
  if (minLength !== null && raw.length < minLength) fail("too_short");
  return raw;
}

// ── Dates ─────────────────────────────────────────────────────────────────────────────

function calendarOf(context: QueryContext): CalendarContext {
  return { today: todayOf(context), weekStart: context.workspace.weekStart };
}

/** Runs a date resolution; a date that goes outside the calendar is a problem. */
function onCalendar<T>(resolve: () => T): T {
  try {
    return resolve();
  } catch (error) {
    if (isAppError(error) && error.details.reason === "date_out_of_range") {
      return fail("out_of_calendar");
    }
    throw error;
  }
}

function dateValue(raw: unknown, calendar: () => CalendarContext): string {
  if (typeof raw === "string") return isCalendarDate(raw) ? raw : fail("wrong_type");
  if (!isPlainObject(raw)) return fail("wrong_type");
  const kind = own(raw, "kind");
  if (kind === "fixed" && Object.keys(raw).length === 2) {
    const value = own(raw, "value");
    return isCalendarDate(value) ? value : fail("wrong_type");
  }
  const preset = own(raw, "preset");
  if (kind === "relative" && Object.keys(raw).length === 2) {
    if (preset === "today" || preset === "yesterday") {
      return onCalendar(() => resolveDatePreset(preset, calendar()));
    }
  }
  return fail("wrong_type");
}

function isRangePreset(value: unknown): value is RangePreset {
  return (PAGE_RANGE_PRESETS as readonly unknown[]).includes(value);
}

/** Cap of days of "the last N days": a hundred years. */
const MAX_LAST_DAYS = 36_600;

function rangeValue(raw: unknown, calendar: () => CalendarContext): { from: string; to: string } {
  if (!isPlainObject(raw)) return fail("wrong_type");
  const keys = Object.keys(raw).sort().join(",");
  const kind = own(raw, "kind");
  if (kind === "fixed" && keys === "from,kind,to") {
    const from = own(raw, "from");
    const to = own(raw, "to");
    if (!isCalendarDate(from) || !isCalendarDate(to)) return fail("wrong_type");
    if (from > to) fail("invalid_range");
    return { from, to };
  }
  if (kind === "relative" && keys === "days,kind,preset,previous") {
    const preset = own(raw, "preset");
    const days = own(raw, "days");
    const previous = own(raw, "previous");
    if (!isRangePreset(preset) || typeof previous !== "boolean") return fail("wrong_type");
    let lastDays: number | null = null;
    if (preset === "last_days") {
      if (typeof days !== "number" || !Number.isSafeInteger(days)) return fail("wrong_type");
      if (days < 1 || days > MAX_LAST_DAYS) return fail("wrong_type");
      lastDays = days;
    } else if (days !== null) {
      return fail("wrong_type");
    }
    return onCalendar(() => resolveRangePreset({ preset, days: lastDays, previous }, calendar()));
  }
  return fail("wrong_type");
}

// ── One parameter ───────────────────────────────────────────────────────────────────────

function resolveOne(
  declaration: QueryParameter,
  raw: unknown,
  calendar: () => CalendarContext,
): ResolvedParameter | null {
  if (raw === null) return null;
  const scalar = (value: TypedValue): ResolvedParameter => ({ kind: "scalar", value });
  switch (declaration.type) {
    case "text": {
      const { minLength, maxLength } = declaration.validation;
      return scalar({ type: "text", value: textValue(raw, minLength, maxLength) });
    }
    case "number":
      return scalar(numberValue(raw, declaration.validation));
    case "boolean":
      return typeof raw === "boolean"
        ? scalar({ type: "boolean", value: raw })
        : fail("wrong_type");
    case "date": {
      const value = dateValue(raw, calendar);
      const { min, max } = declaration.validation;
      if (min !== null && value < min) fail("below_min");
      if (max !== null && value > max) fail("above_max");
      return scalar({ type: "date", value });
    }
    case "date_range": {
      const range = rangeValue(raw, calendar);
      const { maxDays } = declaration.validation;
      if (maxDays !== null && rangeLength(range) > maxDays) fail("range_too_long");
      return { kind: "range", ...range };
    }
    case "list": {
      if (!Array.isArray(raw)) return fail("wrong_type");
      if (raw.length === 0) return null;
      const max = Math.min(declaration.validation.maxItems ?? LIST_MAX_ITEMS, LIST_MAX_ITEMS);
      if (raw.length > max) fail("too_many_items");
      const values = raw.map(
        (item: unknown): TypedValue =>
          declaration.itemType === "number"
            ? numberValue(item, { min: null, max: null, integer: false })
            : { type: "text", value: textValue(item, null, null) },
      );
      return { kind: "list", values };
    }
    case "choice": {
      if (typeof raw !== "string") return fail("wrong_type");
      if (!declaration.options.some((option) => option.value === raw)) fail("not_an_option");
      return scalar({ type: "text", value: raw });
    }
  }
}

/** The default value written as whoever asks would send it. */
function defaultInput(declaration: QueryParameter): unknown {
  return declaration.default;
}

// ── All ──────────────────────────────────────────────────────────────────────────────

/**
 * Checks the values that arrive for a query and leaves them ready. `input` is what whoever asks
 * sent: an object with one value per name, or nothing.
 *
 * It throws `validation_failed` (reason `invalid_parameters`) with all the problems together, each
 * with the parameter name. The error never brings a value.
 */
export function resolveParameters(
  declarations: readonly QueryParameter[],
  input: unknown,
  context: QueryContext,
): ResolvedParameters {
  if (input !== undefined && input !== null && !isPlainObject(input)) {
    throw new AppError(
      "validation_failed",
      "Parameters must be an object with one value per name",
      {
        details: { reason: "invalid_parameters", problems: [] },
      },
    );
  }
  const given: Record<string, unknown> = input ?? {};
  let calendar: CalendarContext | undefined;
  const calendarOnce = (): CalendarContext => {
    if (calendar === undefined) {
      assertQueryContext(context);
      calendar = calendarOf(context);
    }
    return calendar;
  };

  const problems: ParameterProblem[] = [];
  const values = new Map<string, ResolvedParameter | null>();
  const declared = new Set(declarations.map((declaration) => declaration.name));
  for (const name of Object.keys(given)) {
    if (problems.length >= PARAMETER_MAX_PROBLEMS) break;
    if (!declared.has(name)) problems.push({ parameter: name, problem: "unknown_parameter" });
  }
  for (const declaration of declarations) {
    const raw = Object.hasOwn(given, declaration.name)
      ? given[declaration.name]
      : defaultInput(declaration);
    try {
      const value = resolveOne(declaration, raw === undefined ? null : raw, calendarOnce);
      if (value === null && declaration.required) fail("required");
      values.set(declaration.name, value);
    } catch (error) {
      if (!(error instanceof Invalid)) throw error;
      problems.push({ parameter: declaration.name, problem: error.problem });
    }
  }
  if (problems.length > 0) {
    // The names of what is undeclared come from whoever asks: they are named cut short, and only
    // the first ones, so that the error does not grow with what they send.
    const shown = problems
      .slice(0, PARAMETER_MAX_PROBLEMS)
      .map((p) => ({ ...p, parameter: p.parameter.slice(0, 64) }));
    const names = shown.map((p) => p.parameter).join(", ");
    throw new AppError("validation_failed", `Invalid parameters: ${names}`, {
      details: { reason: "invalid_parameters", problems: shown },
    });
  }
  return values;
}

/** Checks that an already checked value is still in the single shape of its type. */
export function assertTypedValue(value: TypedValue): void {
  if (!isCommonValue(value.type, value.value)) {
    throw new AppError("internal", `A ${value.type} parameter is not in its common form`, {
      details: { reason: "invalid_parameter_value" },
    });
  }
}

/**
 * The parameter values in a stable shape, for the cache key and for the fingerprint the history
 * keeps. The names go in order; two requests with the same values give the same even if they send
 * them in another order.
 */
export function normalizedParameters(values: ResolvedParameters): JsonValue {
  const out: Record<string, JsonValue> = {};
  const typed = (value: TypedValue): JsonValue => [
    value.type,
    value.value as CommonValue & JsonValue,
  ];
  for (const name of [...values.keys()].sort()) {
    const value = values.get(name) ?? null;
    if (value === null) out[name] = null;
    else if (value.kind === "scalar") out[name] = typed(value.value);
    else if (value.kind === "list") out[name] = value.values.map(typed);
    else out[name] = { from: value.from, to: value.to };
  }
  return out;
}
