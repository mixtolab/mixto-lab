/**
 * The period a question to a model is compared with (ADR 0162 and 0255): which range it comes from, which
 * range is requested from the source and with which current day each day of the other period is joined.
 *
 * The rows of the other period are read as if they had happened on the day they are compared with: that way a
 * cut by day, week, month or level of an own calendar falls in the same row of the response, and a calendar
 * filter looks at the same days in both. Nothing else moves: the permission, the validity of a relationship
 * and the exchange rate are those of the true day of the row.
 */
import type { CommonType, SqlDialect } from "@mixto/connectors";
import type { DataModelAnswerComparison, DataModelDateKind } from "@mixto/core/data-model";
import { ofWholeMonths, type PeriodPlan, pairedDays, planCalendar, planShift } from "../compare";
import type { CalendarAlignment, ShiftRule } from "../compare-dates";
import { addDays, type DateRange, dayNumber, isCalendarDate, rangeLength } from "../dates";
import type { DayOf } from "./engine-context";
import { questionError } from "./errors";
import type { Prepared } from "./prepare";
import {
  bucketExpression,
  dateLiteral,
  dayStartLiteral,
  daysBetween,
  labelTree,
  type ModelCalendarRules,
  type PeriodLevel,
  periodStart,
} from "./time";

/** A stored comparison rule, already read for the range being compared. */
export type ModelComparisonRule =
  | ShiftRule
  | { readonly kind: "calendar"; readonly alignment: CalendarAlignment };

/**
 * How a day of the other period falls in a cut: the period of `level`, or the day it is compared with.
 */
export type ComparedLevel = PeriodLevel | null;

export interface ComparedPeriod {
  readonly against: DataModelAnswerComparison["against"];
  /** With `shift`, how long before. */
  readonly shift?: NonNullable<DataModelAnswerComparison["shift"]>;
  readonly current: DateRange;
  /** The last current day that is compared: the end of the range or, up to the same point, today. */
  readonly until: string;
  /** What is requested from the source. `null`: no date has anything to be compared with. */
  readonly fetch: DateRange | null;
  /** The current period has not ended yet. */
  readonly inProgress: boolean;
  /** And it is compared only up to today. */
  readonly samePoint?: true;
  readonly unpaired: {
    /**
     * Dates of the range that have nothing to be compared with: 29 February against a year without
     * it.
     */
    readonly current: readonly string[];
    /**
     * Dates of the other period that are not compared with any: from 29 to 31 January against February.
     */
    readonly compared: readonly string[];
  };
  /** Only the days that are the pair of some count: a calendar with scattered pairs. */
  readonly onlyPaired: boolean;
  /** The current day of each day of the other period. */
  readonly exact: ReadonlyMap<string, string>;
  /** The same, with the days left over at the end of a month placed on its last day. */
  readonly near: ReadonlyMap<string, string>;
}

/** Whether a cut of that level leaves out the days that are not compared with any. */
export const dropsUnpaired = (level: ComparedLevel): boolean =>
  level === null || !ofWholeMonths(level);

/**
 * The days the question asks for in the common date. A bound it does not say comes as `null`, and the
 * whole as `null` if what it asks for is not a stretch of days.
 */
export function rangeAsked({ model, question }: Pick<Prepared, "model" | "question">): {
  readonly from: string | null;
  readonly to: string | null;
} | null {
  const field = model.time?.dimension ?? "";
  let from: string | null = null;
  let to: string | null = null;
  const since = (day: string) => {
    if (from === null || day > from) from = day;
  };
  const until = (day: string) => {
    if (to === null || day < to) to = day;
  };
  const day = String;
  for (const filter of question.filters) {
    if (filter.field !== field) continue;
    const values = "value" in filter ? [filter.value].flat() : [];
    if (!values.every(isCalendarDate)) return null;
    switch (filter.op) {
      case "eq":
        since(day(filter.value));
        until(day(filter.value));
        break;
      case "gte":
        since(day(filter.value));
        break;
      case "gt":
        since(addDays(day(filter.value), 1));
        break;
      case "lte":
        until(day(filter.value));
        break;
      case "lt":
        until(addDays(day(filter.value), -1));
        break;
      case "between":
        since(day(filter.value[0]));
        until(day(filter.value[1]));
        break;
      default:
        // A list of loose days, or all but one, is not a period that can be moved.
        return null;
    }
  }
  return { from, to };
}

/** The same, only if it has a start and an end. */
export function commonRange(prepared: Prepared): DateRange | null {
  const { from = null, to = null } = rangeAsked(prepared) ?? {};
  return from === null || to === null ? null : { from, to };
}

/** The period a question compares: it is needed with a start and an end. */
function questionRange(prepared: Prepared): DateRange {
  const field = prepared.model.time?.dimension ?? "";
  if (rangeAsked(prepared) === null) throw questionError("date_filter_not_comparable", { field });
  const range = commonRange(prepared);
  if (range !== null) return range;
  const { model, question } = prepared;
  const other = question.filters.find(
    (one) => Object.hasOwn(model.dimensions, one.field) && model.dimensions[one.field]?.date,
  );
  if (other === undefined) throw questionError("range_not_chosen", { field });
  throw questionError("range_of_another_date", { field, filtered: other.field });
}

/** A shift of one year is named for what it is, whoever asked for it. */
const nameOf = (rule: ShiftRule): ComparedPeriod["against"] =>
  rule.unit === "year" && rule.amount === 1 ? "previous_year" : "shift";

async function planFor(
  prepared: Prepared,
  current: DateRange,
  until: string,
): Promise<Pick<ComparedPeriod, "against" | "shift"> & { readonly plan: PeriodPlan }> {
  const { question, input } = prepared;
  const { compare } = question;
  const shift = (rule: ShiftRule) => {
    const against = nameOf(rule);
    const { amount, unit } = rule;
    return {
      against,
      ...(against === "shift" ? { shift: { amount, unit } } : {}),
      plan: planShift(rule, current, until),
    };
  };
  switch (compare?.kind) {
    case "previous_period":
      return { against: compare.kind, plan: planShift(compare, current, until) };
    case "previous_year":
      return shift({ kind: "shift", amount: 1, unit: "year" });
    case "shift":
      return shift(compare);
    case "rule": {
      const rule = await input.comparisonRule(compare.name, { from: current.from, to: until });
      if (rule === null) throw questionError("rule_not_found", { name: compare.name });
      if (rule.kind === "shift") return shift(rule);
      return { against: "calendar", plan: planCalendar(rule.alignment, current, until) };
    }
    default:
      throw questionError("invalid_question");
  }
}

/**
 * The comparison period of the question, or `null` if it does not compare. `today`: in the model's
 * zone.
 */
export async function comparedPeriod(
  prepared: Prepared,
  today: string,
): Promise<ComparedPeriod | null> {
  if (prepared.question.compare === null) return null;
  const current = questionRange(prepared);
  // A reversed range has no day: nor anything to be compared with.
  const empty = rangeLength(current) < 1;
  const inProgress = current.from <= today && today <= current.to;
  const samePoint = prepared.question.until === "same_point" && inProgress;
  const until = samePoint ? today : current.to;
  // Before walking the days: that they fit.
  const days = empty ? [] : daysBetween(current.from, until);
  const planned = empty ? null : await planFor(prepared, current, until);
  const plan = planned?.plan ?? null;
  const fetch = plan?.fetch ?? null;
  const { exact, near, alone, left } = pairedDays(days, plan);
  return {
    against: planned?.against ?? "shift",
    ...(planned?.shift === undefined ? {} : { shift: planned.shift }),
    current,
    until,
    fetch,
    inProgress,
    ...(samePoint ? { samePoint } : {}),
    unpaired: { current: alone, compared: left },
    onlyPaired: (plan?.only ?? null) !== null,
    exact,
    near,
  };
}

/** The current day a day of the other period takes in a cut, or `null` if it goes in none. */
function placed(
  period: ComparedPeriod,
  level: ComparedLevel,
  rules: ModelCalendarRules | null,
): (day: string) => string | null {
  const pairs = dropsUnpaired(level) ? period.exact : period.near;
  return (day) => {
    const pair = pairs.get(day);
    if (pair === undefined) return null;
    return level === null || rules === null ? pair : periodStart(pair, level, rules);
  };
}

/** The values of the cut that have some day to be compared with. */
export function comparedLabels(
  period: ComparedPeriod,
  level: ComparedLevel,
  rules: ModelCalendarRules | null,
): ReadonlySet<string> {
  const at = placed(period, level, rules);
  const pairs = dropsUnpaired(level) ? period.exact : period.near;
  return new Set([...pairs.keys()].flatMap((day) => at(day) ?? []));
}

/**
 * Whether the periods of a table with a piece of data every `grain` are compared whole: each period of
 * the other side has to fall, complete, in a single one of this one. A month against seven days back
 * does not.
 */
export function keepsGrain(
  period: ComparedPeriod,
  grain: string,
  rules: ModelCalendarRules | null,
): boolean {
  if (grain === "day" || grain === "hour" || period.fetch === null) return true;
  if (rules === null || !(["week", "month", "quarter", "year"] as string[]).includes(grain)) {
    return false;
  }
  const level = grain as PeriodLevel;
  return daysBetween(period.fetch.from, period.fetch.to).every((day) => {
    const own = period.near.get(day);
    const start = period.near.get(periodStart(day, level, rules));
    return own !== undefined && start !== undefined && periodStart(own, level, rules) === start;
  });
}

/**
 * A date of the source, shifted so many days. `null`: the source does not say how it is written.
 */
function shifted(dialect: SqlDialect): ((date: string, days: number) => string) | null {
  const { whole, add_days: add } = dialect.formulas ?? {};
  if (whole === undefined || add === undefined) return null;
  return (date, days) => {
    const count = whole.replaceAll("{0}", () => `(${days})`);
    return add.replace(/\{([01])\}/g, (_, hole) => (hole === "0" ? date : count));
  };
}

/** The date of the rows of the other period, as the source delivers it. */
export interface RawDate {
  readonly type: CommonType;
  readonly kind: DataModelDateKind;
  /**
   * The first and last day with rows on asking, or `null` if there were none: nothing outside them is
   * written.
   */
  readonly within: readonly [string, string] | null;
}

/**
 * The days that are written: those of the other period that also have rows. None if it ends before starting.
 */
function written(fetch: DateRange | null, within: RawDate["within"]): DateRange {
  if (fetch === null || within === null) return { from: "9999-12-31", to: "0001-01-01" };
  const [first, last] = within;
  const [, from = first] = [first, fetch.from].sort();
  const [to = last] = [last, fetch.to].sort();
  return { from, to };
}

/** How the date of a row is read to know its day, and from where each day written the same as it starts. */
function dayReader(dialect: SqlDialect, zone: string, { type, kind }: RawDate) {
  const instant = type === "datetime" && kind === "instant";
  const named = dialect.parameterTypes?.date ?? "date";
  return {
    x: (ref: string) => (type === "datetime" && !instant ? `CAST(${ref} AS ${named})` : ref),
    bound: (day: string) =>
      instant ? dayStartLiteral(dialect, day, "instant", zone) : dateLiteral(dialect, day),
  };
}

/**
 * An expression over the date of a row of the other period: `write` of what `at` says of its day. Consecutive
 * days with the same go in a single stretch. Only those that have rows are written, because a range of
 * decades over two years of data would be thousands of empty stretches; `outside` says whether a row arrived
 * that was left outside.
 */
function byRuns<T extends string | number>(
  dialect: SqlDialect,
  zone: string,
  { fetch }: ComparedPeriod,
  raw: RawDate,
  at: (day: string) => T | null,
  write: (value: T, date: string) => string,
): DayOf {
  const starts: string[] = [];
  const values: (T | null)[] = [];
  const { from, to } = written(fetch, raw.within);
  const days = from > to ? [] : daysBetween(from, to);
  for (const day of days) {
    const value = at(day);
    if (values.length > 0 && values.at(-1) === value) continue;
    starts.push(day);
    values.push(value);
  }
  const { x: read, bound } = dayReader(dialect, zone, raw);
  const bounds = [...starts, ...(days.length === 0 ? [] : [addDays(to, 1)])].map(bound);
  const named = dialect.parameterTypes?.date ?? "date";
  return (ref) => {
    const x = read(ref);
    const labels = values.map((value) =>
      value === null ? `CAST(NULL AS ${named})` : write(value, x),
    );
    const { value, outside } = bucketExpression(x, bounds, labels);
    // Without a period to compare with no row is read, and none can have been left outside.
    return { value, outside: fetch === null ? null : outside };
  };
}

/**
 * How it is written, for the source, in which cut a date of the other period falls. By day, how many days
 * it shifts is written, and not each day: a condition per day is copied in each place that uses it, and a
 * source that compiles its queries takes longer to prepare it than to add up. An instant is not shifted:
 * its day is said by the edges of the model's zone, as in every cut by day.
 */
export function comparedDay(
  dialect: SqlDialect,
  zone: string,
  period: ComparedPeriod,
  raw: RawDate,
  level: ComparedLevel,
  rules: ModelCalendarRules | null,
): DayOf {
  const at = placed(period, level, rules);
  const shift = shifted(dialect);
  const instant = raw.type === "datetime" && raw.kind === "instant";
  if (shift === null || instant || (level !== null && level !== "day")) {
    return byRuns(dialect, zone, period, raw, at, (day) => dateLiteral(dialect, day));
  }
  const days = (day: string) => {
    const pair = at(day);
    return pair === null ? null : dayNumber(pair) - dayNumber(day);
  };
  return byRuns(dialect, zone, period, raw, days, (count, date) => shift(date, count));
}

/**
 * One in the rows that are compared with some day, and zero in the rest. `null` if every day has a pair.
 * Those that do not are written only if they have rows (`value` is `null` if none): a row of another day
 * arrived after asking for the range, and `outside` marks it.
 */
export function hasPair(
  dialect: SqlDialect,
  zone: string,
  period: ComparedPeriod,
  raw: RawDate,
): ((ref: string) => { readonly value: string | null; readonly outside: string | null }) | null {
  const { fetch } = period;
  if (fetch === null || daysBetween(fetch.from, fetch.to).every((day) => period.exact.has(day))) {
    return null;
  }
  const { from, to } = written(fetch, raw.within);
  const starts: string[] = [];
  const values = ["1"];
  for (const day of from > to ? [] : [...daysBetween(from, to), addDays(to, 1)]) {
    const value = day > to || period.exact.has(day) ? "1" : "0";
    if (values.at(-1) === value) continue;
    starts.push(day);
    values.push(value);
  }
  const { x: read, bound } = dayReader(dialect, zone, raw);
  const bounds = starts.map(bound);
  const ends = [from, addDays(to, 1)].map(bound);
  return (ref) => {
    const x = read(ref);
    return {
      value: starts.length === 0 ? null : labelTree(x, bounds, values),
      outside: from > to ? `${x} IS NOT NULL` : `${x} < ${ends[0]} OR ${x} >= ${ends[1]}`,
    };
  };
}
