/**
 * The time of a model (ADR 0225 and 0237): which levels can be asked over a date, where each period
 * starts and how the source is asked to put each row in its own.
 *
 * The source knows nothing of periods or zones: the engine calculates the edges (with the model's
 * zone and the same reader as the widgets) and writes them as a tree of comparisons. That way a
 * source that only compares dates groups by week, fiscal month or day of another zone the same as
 * the engine. What is written in the text comes from here and is checked before: never a value from
 * whoever asks.
 */
import type { SqlDialect } from "@mixto/connectors";
import { AppError, PERIOD_LEVELS, type PeriodLevel, zoneClock } from "@mixto/core";
import type { DataModel, DataModelDateKind } from "@mixto/core/data-model";
import { addDays, dayNumber, isCalendarDate, isoWeekday } from "../dates";

export interface ModelCalendarRules {
  /** 1 Monday ... 7 Sunday. */
  readonly weekStart: number;
  /** Month the year starts in, 1 to 12. */
  readonly yearStartMonth: number;
}

/** How many edges fit in a statement. More days or periods are not written. */
export const MODEL_MAX_PERIODS = 40_000;

export type { PeriodLevel };

export function isPeriodLevel(level: string): level is PeriodLevel {
  return (PERIOD_LEVELS as readonly string[]).includes(level);
}

/** The own levels of the model's calendar, from the most general to the most detailed. */
export function calendarLevels(model: DataModel): string[] {
  return model.time?.calendar?.levels.map((level) => level.name) ?? [];
}

/**
 * Whether a table with a piece of data every `grain` can be cut by `level`: each period of the
 * level has to contain whole periods of the table. There is no cutting by hour in this version.
 */
export function canCut(model: DataModel, grain: string, level: string): boolean {
  if (level === "hour") return false;
  if (grain === level || grain === "hour" || grain === "day") return true;
  if (grain === "month") return level === "quarter" || level === "year";
  if (grain === "quarter") return level === "year";
  const own = calendarLevels(model);
  const at = own.indexOf(grain);
  // An own level is composed of those below: those earlier in the list fit in it.
  if (at >= 0) return own.indexOf(level) >= 0 && own.indexOf(level) < at;
  return false;
}

function monthStart(year: number, month: number): string {
  const shifted = year + Math.floor((month - 1) / 12);
  const inYear = ((((month - 1) % 12) + 12) % 12) + 1;
  if (shifted < 1 || shifted > 9999) {
    throw new AppError("validation_failed", "The date falls outside the years 0001 to 9999", {
      details: { reason: "date_out_of_range" },
    });
  }
  return `${String(shifted).padStart(4, "0")}-${String(inYear).padStart(2, "0")}-01`;
}

/** The first day of the period of `level` that `day` falls in. */
export function periodStart(day: string, level: PeriodLevel, rules: ModelCalendarRules): string {
  if (level === "day") return day;
  if (level === "week") return addDays(day, -((isoWeekday(day) - rules.weekStart + 7) % 7));
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  if (level === "month") return monthStart(year, month);
  // Months that go since the business year started.
  const into = (month - rules.yearStartMonth + 12) % 12;
  return monthStart(year, month - (level === "quarter" ? into % 3 : into));
}

/**
 * The first day of the period following the one starting at `start`, or `null` if it cannot be
 * written.
 */
export function nextPeriod(start: string, level: PeriodLevel): string | null {
  if (start >= "9998-01-01") return null;
  if (level === "day") return addDays(start, 1);
  if (level === "week") return addDays(start, 7);
  const step = level === "month" ? 1 : level === "quarter" ? 3 : 12;
  return monthStart(Number(start.slice(0, 4)), Number(start.slice(5, 7)) + step);
}

// ── What is written in the text ──────────────────────────────────────────────────────

const DATE_TEXT = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_TEXT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z?$/;

function typeName(dialect: SqlDialect, key: "date" | "datetime" | "instant"): string {
  const fallback = { date: "date", datetime: "timestamp", instant: "timestamp with time zone" };
  return dialect.parameterTypes?.[key] ?? fallback[key];
}

/** A date written in the query. Only what the engine calculated or read, with its shape checked. */
export function dateLiteral(dialect: SqlDialect, day: string): string {
  if (!DATE_TEXT.test(day) || !isCalendarDate(day)) {
    throw new AppError("internal", "A date written in the query is not a calendar date");
  }
  return `CAST('${day}' AS ${typeName(dialect, "date")})`;
}

/** A date and time: with `Z`, an instant; without it, a clock time. */
export function datetimeLiteral(dialect: SqlDialect, value: string): string {
  if (!DATETIME_TEXT.test(value)) {
    throw new AppError("internal", "A time written in the query does not have its common form");
  }
  const key = value.endsWith("Z") ? "instant" : "datetime";
  return `CAST('${value}' AS ${typeName(dialect, key)})`;
}

/** The first moment of a day: for an instant, in the model's zone. */
export function dayStartLiteral(
  dialect: SqlDialect,
  day: string,
  kind: DataModelDateKind,
  zone: string,
): string {
  if (kind === "local") return datetimeLiteral(dialect, `${day}T00:00:00`);
  const start = new Date(zoneClock(zone).startOfDay(dayNumber(day))).toISOString();
  return datetimeLiteral(dialect, start);
}

/** The day a value read from the source falls on (`date`, or a local or instant `datetime`). */
export function localDayOf(value: string, kind: DataModelDateKind, zone: string): string {
  if (kind === "local" || value.length === 10) return value.slice(0, 10);
  return zoneClock(zone).dateAt(new Date(value).getTime());
}

/**
 * How many `CASE` the tree of stretches nests at most. SQL Server admits ten, and what reads the value
 * adds up to two more around it (ADR 0332).
 */
const TREE_DEPTH = 8;

/**
 * Each stretch with its own: one more than the edges that separate them, and the first and last have no end.
 * Each node takes the branches it needs to stay within `TREE_DEPTH`: two up to 256 stretches.
 */
export function labelTree(x: string, bounds: readonly string[], labels: readonly string[]): string {
  let branches = 2;
  while (branches ** TREE_DEPTH < labels.length) branches += 1;
  const node = (from: number, to: number): string => {
    if (to - from === 1) return labels[from] ?? "NULL";
    // Where each part starts; with fewer stretches than branches, the empty parts are left out.
    const starts = Array.from(
      { length: branches },
      (_, i) => from + Math.floor((i * (to - from)) / branches),
    );
    const cuts = [...new Set(starts)];
    const whens = cuts
      .slice(1)
      .map((end, i) => `WHEN ${x} < ${bounds[end - 1]} THEN ${node(cuts[i] ?? from, end)}`);
    return `CASE ${whens.join(" ")} ELSE ${node(cuts.at(-1) ?? from, to)} END`;
  };
  return node(0, labels.length);
}

/**
 * The expression that gives, for value `x`, the label of the stretch it falls in: `labels[i]` if
 * `bounds[i] <= x < bounds[i + 1]`. Null for a null and for what falls outside the edges; what is outside
 * meets the condition `outside`. It is a tree: each row makes a handful of comparisons, however many
 * stretches there are.
 */
export function bucketExpression(
  x: string,
  bounds: readonly string[],
  labels: readonly string[],
): { readonly value: string; readonly outside: string } {
  // Without any value on asking for the range there are no edges: any that appears was left out.
  // The null says its type: alone, a source reads it as text and does not compare it with a date.
  const none = { value: "CAST(NULL AS date)", outside: `${x} IS NOT NULL` };
  if (labels.length === 0 && bounds.length === 0) return none;
  if (bounds.length !== labels.length + 1) {
    throw new AppError("internal", "Every period needs its two bounds");
  }
  const first = bounds[0];
  const last = bounds.at(-1);
  if (labels.length === 0 || first === undefined || last === undefined) return none;
  const beyond = `${x} < ${first} OR ${x} >= ${last}`;
  return {
    value: `CASE WHEN ${x} IS NULL OR ${beyond} THEN NULL ELSE ${labelTree(x, bounds.slice(1, -1), labels)} END`,
    outside: beyond,
  };
}

/** The days between two, both included. */
export function daysBetween(from: string, to: string): string[] {
  const first = dayNumber(from);
  const count = dayNumber(to) - first + 1;
  if (count > MODEL_MAX_PERIODS) throw tooLongError();
  return Array.from({ length: Math.max(0, count) }, (_, i) => addDays(from, i));
}

export function tooLongError(): AppError {
  return new AppError("validation_failed", "The dates of the data span too many periods", {
    details: { reason: "date_span_too_long", max: MODEL_MAX_PERIODS },
  });
}
