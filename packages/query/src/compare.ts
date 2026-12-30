/**
 * The alignment of a comparison (F2 task 7, ADR 0162): it takes the current result and that of the
 * period it is compared with, applies the same shape to both (ADR 0160) and pairs their rows.
 *
 * Pairing is by key, never by position: the dimensions are equal and the date goes through the
 * rule. That way a day without data in one of the series stays as a gap and does not shift the
 * others.
 *
 * It reads nothing: the two results arrive from the caller, who requested them with the person's
 * access.
 */
import type { CommonValue, Row } from "@mixto/connectors";
import {
  AppError,
  calculatedInputs,
  groupField,
  groupLevel,
  type PageShape,
  type PeriodLevel,
} from "@mixto/core";
import { FORMULA_FUNCTIONS, type FormulaNode } from "@mixto/core/formula";
import {
  CALENDAR_MAX_DAYS,
  type CalendarAlignment,
  shiftDate,
  shiftRange,
  wholeWeeksOf,
} from "./compare-dates";
import { comparisonProblem, type PeriodAlignment, shiftOf } from "./compare-rules";
import { clockTurns, type TimePoint, timeKey, timeReader } from "./compare-times";
import { type ComparedValue, compareValues, uncompared } from "./compare-variation";
import { type PlacedDates, periodReader } from "./date-levels";
import { addDays, type DateRange, dayNumber, rangeLength } from "./dates";
import type { QueryResult } from "./execute";
import { daysBetween } from "./model/time";
import {
  resolveField,
  type ShapeComparedPeriod,
  type ShapeContext,
  type ShapedColumn,
  type ShapedResult,
  type ShapeFieldRef,
  type ShapeRequest,
  shapeResult,
} from "./shape";
import { looksAtComparison } from "./shape-formulas";
import { badValue, valueKey } from "./shape-values";

type Raw = Pick<QueryResult, "columns" | "rows" | "truncated">;
type PageCalculated = NonNullable<PageShape["calculated"]>[number];

// ── The plan: what is requested and what each date is paired with ──────────────────────────────

export interface PeriodPlan {
  /** The current range, already resolved. */
  readonly current: DateRange;
  /** What is requested from the source. `null`: no date has anything to be compared with. */
  readonly fetch: DateRange | null;
  /** The date a current date is compared with. */
  readonly pairOf: (date: string) => string | null;
  /**
   * The only dates of `fetch` that are the comparison, when not all are (a calendar with scattered
   * pairs). `null`: the comparison is the whole `fetch`.
   */
  readonly only: ReadonlySet<string> | null;
  /**
   * How many whole weeks back is closest to the shift, for a series of weeks whose shift does not
   * fall on the start of another week (a year, a month). `null`: the shift is already of whole
   * weeks, or the pairs come from a calendar.
   */
  readonly weeks: number | null;
  /** The last current day that is compared: the end of the range or, up to the same point, today. */
  readonly until: string;
}

/**
 * With `until`, only up to that day of the range (ADR 0312). The rule is still that of the whole
 * range: the twelve days of March elapsed go against the first twelve of February, not against the
 * twelve before.
 */
export function planShift(
  alignment: Exclude<PeriodAlignment, { kind: "calendar" }>,
  current: DateRange,
  until: string = current.to,
): PeriodPlan {
  const rule = shiftOf(alignment, current);
  const pairOf = (date: string) => shiftDate(date, rule);
  const whole = shiftRange(current, rule);
  const plan = { current, only: null, weeks: wholeWeeksOf(current, rule) };
  if (until >= current.to) return { ...plan, fetch: whole, pairOf, until: current.to };
  // The last day with a pair: 30 March against February goes up to the 28th.
  let last: string | null = null;
  for (let offset = 0; offset < 4 && last === null; offset += 1) {
    const day = addDays(until, -offset);
    if (day < current.from) break;
    last = pairOf(day);
  }
  return {
    ...plan,
    fetch: whole === null || last === null || last < whole.from ? null : { ...whole, to: last },
    pairOf: (date) => (date > until ? null : pairOf(date)),
    until,
  };
}

/** The calendar was already read only up to `until`: the days after it have no pair. */
export function planCalendar(
  alignment: CalendarAlignment,
  current: DateRange,
  until: string = current.to,
): PeriodPlan {
  return {
    until: until < current.to ? until : current.to,
    current,
    fetch: alignment.range,
    pairOf: (date) => alignment.pairs.get(date) ?? null,
    only: alignment.contiguous ? null : new Set(alignment.pairs.values()),
    weeks: null,
  };
}

/** The levels made of whole months: there a month is compared whole, however many days it has. */
export const ofWholeMonths = (level: PeriodLevel): boolean =>
  level === "month" || level === "quarter" || level === "year";

/**
 * With which day of the current period each day of the other one goes. `exact` has the pairs of the
 * rule; `near` also places on the last day of a month those left over at its end, for the cuts made
 * of whole months. `days` are those of the current range.
 */
export function pairedDays(
  days: readonly string[],
  plan: Pick<PeriodPlan, "fetch" | "pairOf" | "only"> | null,
): {
  readonly exact: ReadonlyMap<string, string>;
  readonly near: ReadonlyMap<string, string>;
  /** Days of the range with nothing to be compared with. */
  readonly alone: readonly string[];
  /** Days of the other period that are not the pair of any. */
  readonly left: readonly string[];
} {
  const exact = new Map<string, string>();
  const alone: string[] = [];
  for (const day of days) {
    const pair = plan?.pairOf(day) ?? null;
    if (pair === null) alone.push(day);
    else exact.set(pair, day);
  }
  const near = new Map(exact);
  const left: string[] = [];
  let last: string | null = null;
  const fetch = plan?.fetch ?? null;
  for (const day of fetch === null ? [] : daysBetween(fetch.from, fetch.to)) {
    const pair = exact.get(day);
    if (pair !== undefined) {
      last = pair;
      continue;
    }
    // With scattered pairs, the days in between are not part of the comparison.
    if (plan?.only !== null) continue;
    left.push(day);
    // On shifting by months days are only left over at the end of one, after those that do have a
    // pair.
    if (last !== null) near.set(day, last);
  }
  return { exact, near, alone, left };
}

/** The level the shape groups that column by, or `null`: by the whole column, or not at all. */
export function levelOf(shape: PageShape | undefined, field: string): PeriodLevel | null {
  const entry = shape?.groupBy?.find((one) => groupField(one) === field);
  return entry === undefined ? null : groupLevel(entry);
}

/**
 * How a shape that groups its date by a level is compared (ADR 0330). As in a model (ADR 0255), each
 * date of the other period is read as the day of this one it is compared with, and grouped from
 * there: both sides then cut by the same periods.
 */
export interface LeveledPairs {
  readonly level: PeriodLevel;
  readonly placed: PlacedDates;
  /** For each period with some day to be compared with, the first of those days. */
  readonly first: ReadonlyMap<string, string>;
}

export function leveledPairs(
  input: Pick<CompareInput, "request" | "context">,
  date: string | undefined,
  plan: PeriodPlan,
): LeveledPairs | null {
  if (date === undefined) return null;
  const level = levelOf(input.request.shape, date);
  if (level === null) return null;
  const { exact, near } = pairedDays(daysBetween(plan.current.from, plan.current.to), plan);
  const pairs = ofWholeMonths(level) ? near : exact;
  const periodOf = periodReader(level, input.context);
  const first = new Map<string, string>();
  for (const [other, current] of pairs) {
    const period = periodOf(current);
    if (period === null) continue;
    const known = first.get(period);
    if (known === undefined || other < known) first.set(period, other);
  }
  return { level, placed: { field: date, day: (day) => pairs.get(day) ?? null }, first };
}

// ── What comes out ────────────────────────────────────────────────────────────────────────

export interface ComparedRow {
  /** The date that of this row is compared with. `null` without a date or without a pair. */
  readonly comparedWith: string | null;
  /** One value per column of `measures`, in their order. */
  readonly values: readonly ComparedValue[];
}

/** A point that is only in the comparison period: the gap is in the current series. */
export interface ComparisonOnlyRow {
  /** The dimension values, in the order of `dimensions`, as they come from the comparison. */
  readonly keys: readonly CommonValue[];
  /** The current date compared with this one, or `null` if none of the range. */
  readonly currentDate: string | null;
  readonly values: readonly ComparedValue[];
}

export interface ComparedResult {
  /** The current result with its shape, the same as without comparing. */
  readonly current: ShapedResult;
  /** The columns being compared. */
  readonly measures: readonly string[];
  /** The columns by which the rows are paired. */
  readonly dimensions: readonly string[];
  /** The date dimension that goes through the rule, or `null`. */
  readonly dateDimension: string | null;
  /** One for each row of `current`, in its order. */
  readonly rows: readonly ComparedRow[];
  /** Empty if the shape cut rows with `limit`: there it is not known what is missing. */
  readonly comparisonOnly: readonly ComparisonOnlyRow[];
}

export interface CompareInput {
  readonly request: ShapeRequest;
  readonly context: ShapeContext;
  /** The dataset columns that are measures: a shape that does not group uses it. */
  readonly datasetMeasures: ReadonlySet<string>;
  /** The path of `compare` in the document, for the errors. */
  readonly path: string;
  /**
   * The result column that brings the date that filters the range being shifted: the `column` of
   * its parameter in the definition (ADR 0176). `null`: the dataset does not say it, and a date
   * series is not compared. Only the comparison against another period looks at it.
   */
  readonly rangeColumn: string | null;
}

const isNumeric = (column: ShapedColumn): boolean =>
  column.type === "integer" || column.type === "decimal" || column.type === "float";

const isTime = (type: string): boolean => type === "date" || type === "datetime";

/**
 * The request of a shape that is compared, with the columns the comparison looks at even if no slot
 * uses them: those it is paired by and `field`, the measure it is compared with.
 */
export function pairedRequest(request: ShapeRequest, field?: string): ShapeRequest {
  const keep = [...(request.keep ?? []), ...(request.shape?.groupBy?.map(groupField) ?? [])];
  return { ...request, keep: field === undefined ? keep : [...keep, field] };
}

const shapeCurrent = (
  input: CompareInput,
  current: Raw,
  period?: ShapeComparedPeriod,
): ShapedResult => shapeResult(current, pairedRequest(input.request), input.context, period);

/**
 * The calculated ones that already look at the period compared with (`COMPARED`, `CHANGE`, ADR 0283),
 * also through another: they bring only their column and are not compared again.
 */
export function comparingFields(shape: PageShape | undefined): ReadonlySet<string> {
  const names = new Set<string>();
  for (const c of shape?.calculated ?? []) {
    const own = c.op === "formula" && looksAtComparison(c.formula);
    if (own || calculatedInputs(c).some((ref) => names.has(ref))) names.add(c.name);
  }
  return names;
}

/**
 * Whether the figures that are compared are the same with the range cut at `until` (ADR 0312): a
 * plan loaded for the whole month, or orders with a future date, would be counted on one side only.
 * `cut` is the same shape over that shorter range, and not a filter on a date column: the query may
 * filter by day and only show the week. In a series, the points after that day are left out: they
 * have nothing to be compared with, and it is said in each one.
 */
export function sameUpTo(
  request: ShapeRequest,
  current: ShapedResult,
  cut: ShapedResult,
  input: Pick<CompareInput, "datasetMeasures" | "rangeColumn"> & {
    readonly until: string;
    readonly timezone: string;
  },
): boolean {
  const { layout } = pairingOf(
    {
      ...input,
      request,
      path: "",
      context: { timezone: input.timezone, locale: "", variables: {} },
    },
    current,
  );
  const comparing = comparingFields(request.shape);
  // A formula that looks at the other period is a figure on the screen too.
  const figures = [
    ...layout.measures.map(({ column }) => column),
    ...current.columns.filter(({ name }) => comparing.has(name)),
  ];
  const read = cachedReader(input.timezone);
  const rowsOf = (shaped: ShapedResult) => {
    const placeOf = (name: string) => shaped.columns.findIndex((c) => c.name === name);
    const dimensions = layout.dimensions.map(({ name }) => placeOf(name));
    const places = figures.map(({ name }) => placeOf(name));
    const date = placeOf(input.rangeColumn ?? "");
    const rows = shaped.rows.flatMap((row, index) => {
      const rest = index === shaped.restRow;
      const day = rest || !dimensions.includes(date) ? null : read(cell(row, date));
      if (day !== null && day.date > input.until) return [];
      const values = places.map((at) => cell(row, at));
      return [{ key: JSON.stringify([rest, ...dimensions.map((at) => cell(row, at))]), values }];
    });
    // Without an order of its own, each query may bring the groups in a different one.
    return rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  };
  const [whole, shorter] = [rowsOf(current), rowsOf(cut)];
  return (
    whole.length === shorter.length &&
    whole.every(
      ({ key, values }, index) =>
        key === shorter[index]?.key &&
        values.every((value, at) =>
          sameFigure(value, shorter[index]?.values[at] ?? null, figures[at]?.type),
        ),
    )
  );
}

/** Adding the same floating point numbers in another order changes the last digits. */
function sameFigure(a: CommonValue, b: CommonValue, type: ShapedColumn["type"] | undefined) {
  if (type !== "float" || typeof a !== "number" || typeof b !== "number") {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));
}

export interface Layout {
  readonly measures: readonly { name: string; at: number; column: ShapedColumn }[];
  readonly dimensions: readonly { name: string; at: number; column: ShapedColumn }[];
}

function layoutOf(input: CompareInput, shaped: ShapedResult): Layout {
  const measures: Layout["measures"][number][] = [];
  const dimensions: Layout["dimensions"][number][] = [];
  const comparing = comparingFields(input.request.shape);
  shaped.columns.forEach((column, at) => {
    const entry = { name: column.name, at, column };
    const isMeasure =
      column.role === "measure" || (column.role === null && input.datasetMeasures.has(column.name));
    if (!isMeasure) dimensions.push(entry);
    else if (isNumeric(column) && !comparing.has(column.name)) measures.push(entry);
  });
  // A widget whose only figure already looks at the other period has nothing else to compare, and it is
  // not an error.
  if (measures.length === 0 && comparing.size === 0) {
    throw comparisonProblem(input.path, "nothing_to_compare");
  }
  return { measures, dimensions };
}

const cell = (row: Row | undefined, at: number): CommonValue => row?.[at] ?? null;

// ── Another measure of the same result ────────────────────────────────────────────────────

/** Compares against a column the query already brings: nothing is shifted or queried. */
export function compareMeasure(input: CompareInput, current: Raw, field: string): ComparedResult {
  // The column compared against always travels, whether the arriving shape names it or not.
  const shaped = shapeResult(current, pairedRequest(input.request, field), input.context);
  return alignMeasure(input, shaped, field);
}

function alignMeasure(input: CompareInput, shaped: ShapedResult, field: string): ComparedResult {
  const base = shaped.columns.findIndex((column) => column.name === field);
  const against = shaped.columns[base];
  if (against === undefined || !isNumeric(against)) {
    throw comparisonProblem(`${input.path}/against/field`, "against_not_numeric", { name: field });
  }
  const layout = layoutOf(
    { ...input, datasetMeasures: new Set([...input.datasetMeasures, field]) },
    shaped,
  );
  const measures = layout.measures.filter((measure) => measure.name !== field);
  if (measures.length === 0) throw comparisonProblem(input.path, "nothing_to_compare");
  return {
    current: shaped,
    measures: measures.map((m) => m.name),
    dimensions: layout.dimensions.map((d) => d.name),
    dateDimension: null,
    rows: shaped.rows.map((row) => ({
      comparedWith: null,
      values: measures.map((m) =>
        m.column.masked === true || against.masked === true
          ? uncompared(cell(row, m.at), "masked")
          : compareValues(
              { type: m.column.type, value: cell(row, m.at) },
              { type: against.type, value: cell(row, base) },
            ),
      ),
    })),
    comparisonOnly: [],
  };
}

// ── Against another period ────────────────────────────────────────────────────────────────

/**
 * A filter of the shape over a date would leave out, in the other period, just what is meant to be
 * brought: the comparison would come out empty or trimmed and would look like data.
 */
export function assertNoDateFilter(input: CompareInput, columns: Raw["columns"]): void {
  for (const filter of input.request.shape?.filters ?? []) {
    if (!("value" in filter)) continue;
    if (filter.value.kind === "variable") {
      const chosen = input.context.variables[filter.value.name];
      if (chosen === null || chosen === "" || (Array.isArray(chosen) && chosen.length === 0)) {
        continue;
      }
    }
    const column = columns.find((c) => c.name === filter.field);
    if (column !== undefined && isTime(column.type)) {
      throw comparisonProblem(input.path, "date_filter_not_comparable", { field: filter.field });
    }
  }
}

/** Reads each date text only once: reading an instant in a zone is what is expensive. */
function cachedReader(timezone: string): (value: CommonValue) => TimePoint | null {
  const read = timeReader(timezone);
  const known = new Map<string, TimePoint>();
  return (value) => {
    if (value === null) return null;
    if (typeof value !== "string") throw badValue("datetime");
    let point = known.get(value);
    if (point === undefined) {
      const found = read(value);
      if (found === null) throw badValue("datetime");
      known.set(value, found);
      point = found;
    }
    return point;
  };
}

/**
 * The series dates have to fall in the requested range. That the column is that of the range was
 * already proven by `assertRangeColumn`; this proves that the query really filters by it: no point
 * falls after the end of the range, and before the start only one can fall, the stretch (week or
 * month) already begun.
 *
 * With instants it also matters in which zone the source cuts days. If it is not the workspace's
 * (the source session in UTC, for example), it delivers hours of the day next to it, and when the
 * time changes between the two periods the windows stop matching: "no data" would come out in an
 * hour the source does have. That is why an instant before the range is only good if it is the
 * beginning of its day in the workspace's zone, which is what a stretch cut in it gives.
 */
function assertDatesOfRange(
  input: CompareInput,
  name: string,
  points: readonly { value: CommonValue; point: TimePoint | null }[],
  range: DateRange,
  /** Whether one stretch already begun before the range is good. */
  begun = true,
): void {
  const before = new Set<string>();
  const reject = (reason: "date_dimension_outside_range" | "date_dimension_other_zone") =>
    comparisonProblem(input.path, reason, { name, from: range.from, to: range.to });
  for (const { value, point } of points) {
    if (point === null) continue;
    const day = point.date;
    if (day >= range.from && day <= range.to) continue;
    const early = day < range.from;
    if (typeof value === "string" && value.endsWith("Z") && !(early && point.dayStart)) {
      const nextDoor = early ? addDays(day, 1) === range.from : addDays(range.to, 1) === day;
      throw reject(nextDoor ? "date_dimension_other_zone" : "date_dimension_outside_range");
    }
    if (early) before.add(day);
    if (!early || !begun || before.size > 1) throw reject("date_dimension_outside_range");
  }
}

/**
 * The same look, at the first and last date the source has for the other period: between them are all
 * the others.
 */
export function assertRawDates(
  input: CompareInput,
  name: string,
  values: readonly CommonValue[],
  range: DateRange,
): void {
  const read = cachedReader(input.context.timezone);
  const points = values.map((value) => ({ value, point: read(value) }));
  assertDatesOfRange(input, name, points, range, false);
}

/**
 * The rows of the other period that go in some period of a shape that groups by a level. Its keys will
 * be periods of the current calendar, so its dates are looked at here, as the source brought them:
 * all of them in the range that was asked for.
 */
function placedRows(
  input: CompareInput,
  { placed }: LeveledPairs,
  source: Raw,
  read: (value: CommonValue) => TimePoint | null,
  range: DateRange,
): Raw {
  const at = source.columns.findIndex((column) => column.name === placed.field);
  const points = source.rows.map((row) => {
    const value = cell(row, at);
    return { value, point: read(value) };
  });
  assertDatesOfRange(input, placed.field, points, range, false);
  const rows = source.rows.filter((_, index) => {
    const point = points[index]?.point ?? null;
    return point !== null && placed.day(point.date) !== null;
  });
  return { ...source, rows };
}

/** The periods of both sides are of the current calendar: a period is compared with itself. */
const leveledSeries = ({ first }: LeveledPairs): Series => ({
  byDay: true,
  stretches: false,
  pairOf: (_value, point) => (first.has(point.date) ? point.date : null),
});

/**
 * The date dimension is the one that is shifted: it has to be the date the range filters, and that
 * the dataset says (ADR 0176). Without a date dimension (a total, or groups without a date) there
 * is nothing to prove: the `range_param_not_applied` guard already proves that the range reaches
 * the source.
 *
 * With the dimension, the name has to be that of the range column. Without a stated column it
 * cannot be proven, and it is refused: another date that fits entirely in the range (the buyer's
 * sign-up, with the range over the purchase) would pass `assertDatesOfRange` and would pair rows
 * that do not correspond.
 */
function assertRangeColumn(input: CompareInput, dateDimension: string | undefined): void {
  if (dateDimension === undefined) return;
  const { rangeColumn, path } = input;
  if (rangeColumn === null) {
    throw comparisonProblem(path, "date_dimension_unproven", { name: dateDimension });
  }
  if (dateDimension !== rangeColumn) {
    throw comparisonProblem(path, "date_dimension_not_range", {
      name: dateDimension,
      column: rangeColumn,
    });
  }
}

/** How the points of a date series find their pair, decided over those of both periods. */
interface Series {
  /**
   * Whether the series is by days: every point, on both sides, is the beginning of its day.
   */
  readonly byDay: boolean;
  /** Some point falls before its range: it is the start of a stretch (a week, a month). */
  readonly stretches: boolean;
  /** The date a point is compared with, or `null` if it has none. */
  readonly pairOf: (value: CommonValue, point: TimePoint) => string | null;
}

const WEEK = 7;
const weekdayOf = (date: string): number => ((dayNumber(date) % WEEK) + WEEK) % WEEK;

/** Which days of the week that starts on `date` fall in the range, from 0 to 6. */
const daysInside = (date: string, range: DateRange): string => {
  const first = Math.max(0, dayNumber(range.from) - dayNumber(date));
  const last = Math.min(WEEK - 1, dayNumber(range.to) - dayNumber(date));
  return `${first}-${last}`;
};

/**
 * The pairs of a series of weeks when the shift does not fall on the start of another week: 2 March
 * 2026 is a Monday and 2 March 2025 a Sunday, so no week of one period would find its own in the
 * other. All go back the same whole number of weeks, the closest to the shift: that way it stays one
 * to one. `null` if it is not a series of weeks, or if it already pairs as well as it is.
 *
 * It is one if every point of both periods falls on the same day of the week and it does not look
 * like a coincidence: some point falls before its range (only the start of a stretch does), or one
 * of the periods has at least three. A series of days with sales on a single day of the week passes
 * for one: it is compared with the closest of those days, which is of the same range.
 */
function weeklyPairs(
  plan: PeriodPlan,
  pairOf: (day: string) => string | null,
  current: ReadonlySet<string>,
  other: ReadonlySet<string>,
  stretches: boolean,
): ((day: string) => string | null) | null {
  const { weeks, fetch } = plan;
  if (weeks === null || fetch === null || current.size === 0 || other.size === 0) return null;
  if (new Set([...current, ...other].map(weekdayOf)).size !== 1) return null;
  if (!stretches && Math.max(current.size, other.size) < 3) return null;
  const back = (day: string) => addDays(day, -weeks * WEEK);
  const met = (pair: (day: string) => string | null) =>
    [...current].filter((day) => other.has(pair(day) ?? "")).length;
  if (met(back) <= met(pairOf)) return null;
  return (day) => {
    const target = back(day);
    // The week of an edge may bring two days on one side and one on the other: comparing them would
    // give a false change.
    const elapsed = { from: plan.current.from, to: plan.until };
    return daysInside(day, elapsed) === daysInside(target, fetch) ? target : null;
  };
}

function seriesOf(
  plan: PeriodPlan,
  timezone: string,
  pairOf: (day: string) => string | null,
  current: readonly (TimePoint | null)[],
  other: readonly (TimePoint | null)[],
): Series {
  const daysOf = (points: readonly (TimePoint | null)[]) =>
    new Set(points.flatMap((point) => (point === null ? [] : [point.date])));
  const starts = (points: readonly (TimePoint | null)[]) =>
    points.every((point) => point?.dayStart !== false);
  const byDay = starts(current) && starts(other);
  const [here, there] = [daysOf(current), daysOf(other)];
  const { fetch } = plan;
  const stretches =
    [...here].some((day) => day < plan.current.from) ||
    (fetch !== null && [...there].some((day) => day < fetch.from));
  const weekly = byDay ? weeklyPairs(plan, pairOf, here, there, stretches) : null;
  const turns = clockTurns(timezone);
  return {
    byDay,
    stretches,
    pairOf: (value, point) => {
      if (weekly !== null) return weekly(point.date);
      const target = pairOf(point.date);
      if (target === null || byDay) return target;
      // The hour that repeats, or the one the clock skips, may not exist on the other day.
      const instant = typeof value === "string" && value.endsWith("Z");
      return instant && turns(target, point.time) <= point.turn ? null : target;
    },
  };
}

/** Whether a formula looks at other rows of the response: a `TOTAL` or a running one. */
const looksOutside = (node: FormulaNode): boolean =>
  node.kind === "call" &&
  (FORMULA_FUNCTIONS.get(node.fn)?.use === "context" || node.args.some(looksOutside));

/** The calculated ones whose value in the rest row cannot be taken from the rows that were left out. */
function wholeResultCalculations(calculated: readonly PageCalculated[]): ReadonlySet<string> {
  const names = new Set<string>();
  for (const c of calculated) {
    const whole = c.op === "formula" ? looksOutside(c.formula) : c.op !== "ratio";
    if (whole || calculatedInputs(c).some((ref) => names.has(ref))) names.add(c.name);
  }
  return names;
}

/** From the comparison date to the current date. It is built only if there are loose points. */
function inverseOf(plan: PeriodPlan): (date: string) => string | null {
  let inverse: Map<string, string> | undefined;
  return (date) => {
    if (inverse === undefined) {
      inverse = new Map();
      // More than a hundred years of days are not walked: those points are left without their
      // current date.
      const length = rangeLength(plan.current);
      if (length <= CALENDAR_MAX_DAYS) {
        for (let offset = 0; offset < length; offset += 1) {
          const day = addDays(plan.current.from, offset);
          const pair = plan.pairOf(day);
          if (pair !== null) inverse.set(pair, day);
        }
      }
    }
    return inverse.get(date) ?? null;
  };
}

/**
 * What is decided before shaping the current period, if a formula reads the other one (ADR 0283).
 */
interface BeforeShaping {
  readonly period: ShapeComparedPeriod;
  /** The date dimension that goes through the rule, if the shape cuts by one. */
  readonly date: string | undefined;
  /** How the dates are paired, looking at every point of both periods, before cutting. */
  readonly series: Series;
  /** The rows of the other period that are compared. */
  readonly source: Raw | null;
}

/**
 * The date it is paired by and the key of each group, so that `COMPARED` and `CHANGE` read their pair before
 * ordering and cutting. It is the same rule that pairs the rows afterwards (`keyOf`). Whether the series is
 * by days is looked at over all the groups, not only those left under the limit: what a formula gives does
 * not change with the limit.
 */
function beforeShaping(
  input: CompareInput,
  current: Raw,
  comparedRows: (date: string | undefined, leveled: LeveledPairs | null) => Raw | null,
  read: (value: CommonValue) => TimePoint | null,
  plan: PeriodPlan,
  pairOf: (day: string) => string | null,
): BeforeShaping {
  const { path, context } = input;
  const groupBy = input.request.shape?.groupBy?.map(groupField) ?? [];
  const typeOf = (name: string) => current.columns.find((c) => c.name === name)?.type;
  const times = groupBy.filter((name) => {
    const type = typeOf(name);
    return type !== undefined && isTime(type);
  });
  const [date, otherDate] = times;
  if (otherDate !== undefined) {
    throw comparisonProblem(path, "date_dimension_ambiguous", { names: times });
  }
  assertRangeColumn(input, date);
  const leveled = leveledPairs(input, date, plan);
  const source = comparedRows(date, leveled);

  /** The dates of the groups of a period, before cutting. */
  const datesOf = (raw: Raw): readonly CommonValue[] => {
    if (date === undefined) return [];
    const { filters } = input.request.shape ?? {};
    const shape = { ...(filters === undefined ? {} : { filters }), groupBy: [date] };
    return shapeResult(raw, { shape, slots: { date: [date] } }, context).rows.map(
      (row) => row[0] ?? null,
    );
  };
  const pointsOf = (raw: Raw | null) => (raw === null ? [] : datesOf(raw).map(read));
  const series =
    leveled === null
      ? seriesOf(plan, context.timezone, pairOf, pointsOf(current), pointsOf(source))
      : leveledSeries(leveled);
  // With a level, the cut of the date reads the period of each row, in both.
  const cutType = (name: string) =>
    leveled !== null && name === date ? ("date" as const) : typeOf(name);

  const key = (
    values: readonly CommonValue[],
    cuts: readonly number[],
    pair: boolean,
  ): string | null => {
    // Without another period, no date has a pair.
    if (pair && source === null) return null;
    const parts: (string | null)[] = [];
    for (const [i, at] of cuts.entries()) {
      const name = groupBy[at] ?? "";
      const value = values[i] ?? null;
      const type = cutType(name);
      if (type === undefined) throw new AppError("internal", "The cut is not in the result");
      if (name !== date) {
        parts.push(valueKey(type, value));
        continue;
      }
      const point = read(value);
      if (point === null) {
        parts.push(null);
        continue;
      }
      const target = pair ? series.pairOf(value, point) : point.date;
      if (target === null) return null;
      parts.push(timeKey(point, target, series.byDay));
    }
    return JSON.stringify(parts);
  };
  return {
    period: {
      input: source ?? { columns: current.columns, rows: [] },
      key,
      ...(leveled === null ? {} : { placed: leveled.placed }),
    },
    date,
    series,
    source,
  };
}

/** The columns of a shaped result by which its rows are paired, already proven for a period. */
export interface Pairing {
  readonly layout: Layout;
  /** The date dimension that goes through the rule, if there is one. */
  readonly date: Layout["dimensions"][number] | undefined;
}

export function pairingOf(input: CompareInput, shaped: ShapedResult): Pairing {
  const layout = layoutOf(input, shaped);
  const dates = layout.dimensions.filter((d) => isTime(d.column.type));
  const [date, otherDate] = dates;
  if (otherDate !== undefined) {
    throw comparisonProblem(input.path, "date_dimension_ambiguous", {
      names: dates.map((d) => d.name),
    });
  }
  assertRangeColumn(input, date?.name);
  return { layout, date };
}

/** The request that shapes the other period: the same figures, without cutting any row. */
export function otherRequest(input: CompareInput, shaped: ShapedResult): ShapeRequest {
  const { limit: _limit, ...unlimited } = input.request.shape ?? {};
  // What already looks at the other period is not calculated in it: it would have nothing to be
  // compared with.
  const comparing = comparingFields(input.request.shape);
  const stays = (ref: ShapeFieldRef) => !comparing.has(resolveField(ref, input.context));
  const { calculated, sort, ...plain } = unlimited;
  const kept = {
    ...plain,
    ...(calculated === undefined ? {} : { calculated: calculated.filter((c) => stays(c.name)) }),
    ...(sort === undefined ? {} : { sort: sort.filter((one) => stays(one.field)) }),
  };
  return {
    ...input.request,
    ...(input.request.shape === undefined ? {} : { shape: kept }),
    slots: Object.fromEntries(
      Object.entries(input.request.slots).map(([slot, refs]) => [slot, refs.filter(stays)]),
    ),
    // The same columns that came out in the current one, and in the same order.
    keep: shaped.columns.flatMap((column) => (stays(column.name) ? [column.name] : [])),
  };
}

/** What the rest row asks of the rows of the other period that are not of any group in view. */
export function restRequest(
  input: CompareInput,
  { layout }: Pairing,
): { readonly request: ShapeRequest; readonly skipped: ReadonlySet<string> } {
  const shape = input.request.shape ?? {};
  const skipped = wholeResultCalculations(shape.calculated ?? []);
  const calculated = (shape.calculated ?? []).filter((c) => !skipped.has(c.name));
  return {
    skipped,
    request: {
      shape: {
        ...(shape.filters === undefined ? {} : { filters: shape.filters }),
        // A single group with all. It has to be said: only with formulas, without measures, a
        // shape without grouping goes row by row, and there a summary is no good.
        groupBy: [],
        ...(shape.measures === undefined ? {} : { measures: shape.measures }),
        ...(calculated.length === 0 ? {} : { calculated }),
      },
      slots: {},
      keep: layout.measures.map((m) => m.name).filter((name) => !skipped.has(name)),
    },
  };
}
/** What the alignment needs of the other period besides its shaped rows. */
interface OtherSide {
  readonly read: (value: CommonValue) => TimePoint | null;
  readonly pairOf: (day: string) => string | null;
  /** The one already decided, if a formula read the other period before cutting. */
  readonly series: Series | undefined;
  /**
   * The figures of the rest row in the other period, given the keys of the groups that stayed.
   * `null`: whoever calls asks for them apart.
   */
  readonly restOf:
    | ((isKept: (row: Row, columns: Raw["columns"]) => boolean) => ShapedResult)
    | null;
}

/** Each date text and each pair is calculated once: a series repeats its own. */
function readersOf(input: CompareInput, plan: PeriodPlan): Pick<OtherSide, "read" | "pairOf"> {
  const known = new Map<string, string | null>();
  return {
    read: cachedReader(input.context.timezone),
    pairOf: (day) => {
      let pair = known.get(day);
      if (pair === undefined) {
        pair = plan.pairOf(day);
        known.set(day, pair);
      }
      return pair;
    },
  };
}

/**
 * Aligns the current result with that of the other period. `comparison` is `null` only if the plan
 * asks for nothing (`fetch` null).
 */
export function comparePeriod(
  input: CompareInput,
  current: Raw,
  comparison: Raw | null,
  plan: PeriodPlan,
): ComparedResult {
  const { context, path } = input;
  assertNoDateFilter(input, current.columns);
  if (current.truncated || comparison?.truncated === true) {
    // Over a part of the rows, a gap cannot be told from what did not arrive.
    throw comparisonProblem(path, "comparison_truncated");
  }
  const { read, pairOf } = readersOf(input, plan);
  // With scattered pairs, only those dates are the comparison: the source rows are filtered before
  // the shape, so the totals and shares come from them and from nothing else.
  const onlyCompared = (dateName: string | undefined): Raw | null => {
    if (comparison === null || plan.only === null) return comparison;
    const only = plan.only;
    const found =
      dateName === undefined
        ? []
        : comparison.columns.flatMap((c, at) => (c.name === dateName ? [at] : []));
    const [at, again] = found;
    if (at === undefined || again !== undefined) {
      throw comparisonProblem(path, "calendar_not_contiguous");
    }
    return {
      ...comparison,
      rows: comparison.rows.filter((row) => {
        const point = read(cell(row, at));
        return point !== null && only.has(point.date);
      }),
    };
  };

  const comparedRows = (date: string | undefined, leveled: LeveledPairs | null): Raw | null => {
    const source = onlyCompared(date);
    return source === null || leveled === null || plan.fetch === null
      ? source
      : placedRows(input, leveled, source, read, plan.fetch);
  };

  // A formula with `COMPARED` or `CHANGE` reads the other period before ordering and cutting this one (ADR
  // 0283): the date it is paired by and the rule are decided before the shape.
  const early =
    comparingFields(input.request.shape).size > 0
      ? beforeShaping(input, current, comparedRows, read, plan, pairOf)
      : null;
  const shaped = shapeCurrent(input, current, early?.period);
  const pairing = pairingOf(input, shaped);
  if (early !== null && early.date !== pairing.date?.name) {
    throw new AppError("internal", "The comparison paired by another date");
  }
  const leveled = leveledPairs(input, pairing.date?.name, plan);
  const source = early === null ? comparedRows(pairing.date?.name, leveled) : early.source;
  const other =
    source === null
      ? null
      : shapeResult(source, otherRequest(input, shaped), context, undefined, leveled?.placed);
  return align(input, pairing, shaped, other, plan, {
    read,
    pairOf,
    series: early?.series,
    restOf: (isKept) => {
      const from = source ?? { columns: [], rows: [], truncated: false };
      const rows = from.rows.filter((row) => !isKept(row, from.columns));
      return shapeResult({ ...from, rows }, restRequest(input, pairing).request, context);
    },
  }).compared;
}

/** What two results already shaped are compared by: the rest row of a period is left to the caller. */
export type ShapedAgainst =
  | { readonly kind: "measure"; readonly field: string }
  | { readonly kind: "period"; readonly plan: PeriodPlan; readonly other: ShapedResult | null };

/**
 * The same comparison over results that already have their shape, when the source summarized them
 * (`compareInSource`). `paired` are the rows of the other period that a row of this one is compared
 * with: whoever asks for the rest row leaves them out.
 */
export function compareShaped(
  input: CompareInput,
  shaped: ShapedResult,
  against: ShapedAgainst,
): { readonly compared: ComparedResult; readonly paired: readonly number[] } {
  if (against.kind === "measure") {
    return { compared: alignMeasure(input, shaped, against.field), paired: [] };
  }
  const { plan, other } = against;
  return align(input, pairingOf(input, shaped), shaped, other, plan, {
    ...readersOf(input, plan),
    series: undefined,
    restOf: null,
  });
}

/** The current result and that of the other period, already shaped, one row against another. */
function align(
  input: CompareInput,
  pairing: Pairing,
  shaped: ShapedResult,
  other: ShapedResult | null,
  plan: PeriodPlan,
  side: OtherSide,
): { readonly compared: ComparedResult; readonly paired: readonly number[] } {
  const { path } = input;
  const { layout, date } = pairing;
  const { read } = side;
  const cut = shaped.restRow !== null || shaped.rows.length < shaped.rowsBeforeLimit;
  const position = new Map(other?.columns.map((column, at) => [column.name, at]));
  const at = (name: string): number => position.get(name) ?? -1;
  const leveled = leveledPairs(input, date?.name, plan);

  const pointsIn = (rows: readonly Row[], column: number) =>
    rows.map((row) => {
      const value = cell(row, column);
      return { value, point: read(value) };
    });
  const here = date === undefined ? [] : pointsIn(shaped.rows, date.at);
  const there = date === undefined ? [] : pointsIn(other?.rows ?? [], at(date.name));
  if (date !== undefined) {
    assertDatesOfRange(input, date.name, here, plan.current);
    // With scattered pairs, the rows were already left only in the calendar dates. With a level,
    // the keys of the other side are periods of this one: its dates were looked at before grouping.
    if (other !== null && plan.fetch !== null && leveled === null) {
      assertDatesOfRange(input, date.name, there, plan.fetch);
    }
  }
  const series =
    leveled !== null
      ? leveledSeries(leveled)
      : (side.series ??
        seriesOf(
          plan,
          input.context.timezone,
          side.pairOf,
          here.map((one) => one.point),
          there.map((one) => one.point),
        ));

  /** The key of a row; with `pair`, the one its pair has to have. `null`: it has none. */
  const keyOf = (
    values: readonly CommonValue[],
    pair: boolean,
  ): { key: string; comparedWith: string | null } | null => {
    let comparedWith: string | null = null;
    const parts: (string | null)[] = [];
    for (const [i, dimension] of layout.dimensions.entries()) {
      const value = values[i] ?? null;
      if (dimension !== date) {
        parts.push(valueKey(dimension.column.type, value));
        continue;
      }
      const point = read(value);
      if (point === null) {
        parts.push(null);
        continue;
      }
      const target = pair ? series.pairOf(value, point) : point.date;
      if (target === null) return null;
      // A period is compared with itself: what is said is the first day it was compared with.
      if (pair) comparedWith = leveled === null ? target : (leveled.first.get(target) ?? null);
      parts.push(timeKey(point, target, series.byDay));
    }
    return { key: JSON.stringify(parts), comparedWith };
  };

  const comparisonRows = new Map<string, number>();
  const dimensionsOf = (row: Row, indexOf: (i: number) => number): CommonValue[] =>
    layout.dimensions.map((_, i) => cell(row, indexOf(i)));
  const otherDimension = (i: number): number => at(layout.dimensions[i]?.name ?? "");
  other?.rows.forEach((row, index) => {
    const own = keyOf(dimensionsOf(row, otherDimension), false);
    if (own === null) return;
    if (comparisonRows.has(own.key)) throw comparisonProblem(path, "duplicate_key");
    comparisonRows.set(own.key, index);
  });

  const compareRow = (
    row: Row,
    base: Row | undefined,
    from: (name: string) => number,
    skipped: ReadonlySet<string> = new Set(),
  ): ComparedValue[] =>
    layout.measures.map((measure) => {
      const value = cell(row, measure.at);
      if (measure.column.masked === true) return uncompared(value, "masked");
      if (skipped.has(measure.name)) return uncompared(value, "not_comparable");
      return compareValues(
        { type: measure.column.type, value },
        { type: measure.column.type, value: cell(base, from(measure.name)) },
      );
    });

  const matched = new Set<string>();
  const keptKeys = new Set<string>();
  const currentDimension = (i: number): number => layout.dimensions[i]?.at ?? -1;
  const rows: ComparedRow[] = shaped.rows.map((row, index) => {
    if (index === shaped.restRow) return { comparedWith: null, values: [] };
    const wanted = keyOf(dimensionsOf(row, currentDimension), true);
    if (wanted === null || other === null) {
      return {
        comparedWith: null,
        values: layout.measures.map((m) => uncompared(cell(row, m.at), "no_counterpart")),
      };
    }
    // The rule is one to one: two rows look for the same pair only if their dimensions repeat.
    if (keptKeys.has(wanted.key)) throw comparisonProblem(path, "duplicate_key");
    keptKeys.add(wanted.key);
    const found = comparisonRows.get(wanted.key);
    if (found !== undefined) matched.add(wanted.key);
    return {
      comparedWith: wanted.comparedWith,
      values: compareRow(row, found === undefined ? undefined : other.rows[found], at),
    };
  });

  // Stretches that start on different days in each period (months, against so many days back) find
  // no pair at all: every point would say "no data" of a period that has it.
  if (series.stretches && other !== null && here.length > 0 && there.length > 0) {
    const days = new Set(there.map((one) => one.point?.date));
    if (!rows.some((row) => row.comparedWith !== null && days.has(row.comparedWith))) {
      throw comparisonProblem(path, "date_stretches_not_aligned", { name: date?.name ?? "" });
    }
  }

  const restRow = shaped.restRow;
  if (restRow !== null) {
    const row = shaped.rows[restRow] ?? [];
    let values: readonly ComparedValue[];
    if (other === null) {
      values = layout.measures.map((m) => uncompared(cell(row, m.at), "no_counterpart"));
    } else if (side.restOf === null) {
      values = layout.measures.map((m) => uncompared(cell(row, m.at), "not_comparable"));
    } else {
      // The rest of the other period: its rows that are not in any of the groups that stayed.
      let places: readonly number[] | undefined;
      // The candidates are rows, not groups: with a level, their date is read as its period.
      const periodOf =
        leveled === null ? null : periodReader(leveled.level, input.context, leveled.placed.day);
      const total = side.restOf((candidate, columns) => {
        places ??= layout.dimensions.map((d) => columns.findIndex((c) => c.name === d.name));
        const own = keyOf(
          places.map((index, i) => {
            const value = cell(candidate, index);
            return layout.dimensions[i] === date && periodOf !== null ? periodOf(value) : value;
          }),
          false,
        );
        return own !== null && keptKeys.has(own.key);
      });
      values = compareRow(
        row,
        total.rows[0],
        (name) => total.columns.findIndex((c) => c.name === name),
        restRequest(input, pairing).skipped,
      );
    }
    rows[restRow] = { comparedWith: null, values };
  }

  const comparisonOnly: ComparisonOnlyRow[] = [];
  if (!cut && other !== null) {
    const currentDateOf = inverseOf(plan);
    for (const [key, index] of comparisonRows) {
      if (matched.has(key)) continue;
      const row = other.rows[index] ?? [];
      const keys = dimensionsOf(row, otherDimension);
      const dateAt = date === undefined ? -1 : layout.dimensions.indexOf(date);
      const point = dateAt === -1 ? null : read(keys[dateAt] ?? null);
      comparisonOnly.push({
        keys,
        currentDate:
          point === null ? null : leveled === null ? currentDateOf(point.date) : point.date,
        values: layout.measures.map((measure) =>
          measure.column.masked === true
            ? uncompared(null, "masked")
            : compareValues(
                { type: measure.column.type, value: null },
                { type: measure.column.type, value: cell(row, at(measure.name)) },
              ),
        ),
      });
    }
  }

  return {
    compared: {
      current: shaped,
      measures: layout.measures.map((m) => m.name),
      dimensions: layout.dimensions.map((d) => d.name),
      dateDimension: date?.name ?? null,
      rows,
      comparisonOnly,
    },
    paired: [...keptKeys].flatMap((key) => comparisonRows.get(key) ?? []),
  };
}
