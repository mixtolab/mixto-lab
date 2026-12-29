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
import { AppError, calculatedInputs, type PageShape } from "@mixto/core";
import { FORMULA_FUNCTIONS, type FormulaNode } from "@mixto/core/formula";
import { CALENDAR_MAX_DAYS, type CalendarAlignment, shiftDate, shiftRange } from "./compare-dates";
import { comparisonProblem, type PeriodAlignment, shiftOf } from "./compare-rules";
import { type TimePoint, timeKey, timeReader } from "./compare-times";
import { type ComparedValue, compareValues, uncompared } from "./compare-variation";
import { addDays, type DateRange, rangeLength } from "./dates";
import type { QueryResult } from "./execute";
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
}

export function planShift(
  alignment: Exclude<PeriodAlignment, { kind: "calendar" }>,
  current: DateRange,
): PeriodPlan {
  const rule = shiftOf(alignment, current);
  return {
    current,
    fetch: shiftRange(current, rule),
    pairOf: (date) => shiftDate(date, rule),
    only: null,
  };
}

export function planCalendar(alignment: CalendarAlignment, current: DateRange): PeriodPlan {
  return {
    current,
    fetch: alignment.range,
    pairOf: (date) => alignment.pairs.get(date) ?? null,
    only: alignment.contiguous ? null : new Set(alignment.pairs.values()),
  };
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

/** The current result, with the columns it is paired by even if no slot uses them. */
function shapeCurrent(
  input: CompareInput,
  current: Raw,
  period?: ShapeComparedPeriod,
): ShapedResult {
  const keep = [...(input.request.keep ?? []), ...(input.request.shape?.groupBy ?? [])];
  return shapeResult(current, { ...input.request, keep }, input.context, period);
}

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

interface Layout {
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
  const keep = [...(input.request.keep ?? []), field];
  const shaped = shapeCurrent({ ...input, request: { ...input.request, keep } }, current);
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
function assertNoDateFilter(input: CompareInput, current: Raw): void {
  for (const filter of input.request.shape?.filters ?? []) {
    if (!("value" in filter)) continue;
    if (filter.value.kind === "variable") {
      const chosen = input.context.variables[filter.value.name];
      if (chosen === null || chosen === "" || (Array.isArray(chosen) && chosen.length === 0)) {
        continue;
      }
    }
    const column = current.columns.find((c) => c.name === filter.field);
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
    if (!early || before.size > 1) throw reject("date_dimension_outside_range");
  }
}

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
  /**
   * Whether the series is by days: every point of both periods, before cutting, is the beginning of its day.
   */
  readonly byDay: boolean;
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
  onlyCompared: (date: string | undefined) => Raw | null,
  read: (value: CommonValue) => TimePoint | null,
  pairOf: (day: string) => string | null,
): BeforeShaping {
  const { path, context } = input;
  const groupBy = input.request.shape?.groupBy ?? [];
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
  const source = onlyCompared(date);

  /** The dates of the groups of a period, before cutting. */
  const datesOf = (raw: Raw): readonly CommonValue[] => {
    if (date === undefined) return [];
    const { filters } = input.request.shape ?? {};
    const shape = { ...(filters === undefined ? {} : { filters }), groupBy: [date] };
    return shapeResult(raw, { shape, slots: { date: [date] } }, context).rows.map(
      (row) => row[0] ?? null,
    );
  };
  const dayStarts = (raw: Raw | null) =>
    raw === null || datesOf(raw).every((value) => read(value)?.dayStart !== false);
  const byDay =
    date !== undefined && (typeOf(date) === "date" || (dayStarts(current) && dayStarts(source)));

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
      const type = typeOf(name);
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
      const target = pair ? pairOf(point.date) : point.date;
      if (target === null) return null;
      parts.push(timeKey(point, target, byDay));
    }
    return JSON.stringify(parts);
  };
  return {
    period: { input: source ?? { columns: current.columns, rows: [] }, key },
    date,
    byDay,
    source,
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
  assertNoDateFilter(input, current);
  if (current.truncated || comparison?.truncated === true) {
    // Over a part of the rows, a gap cannot be told from what did not arrive.
    throw comparisonProblem(path, "comparison_truncated");
  }
  const read = cachedReader(context.timezone);
  /** The pair of each date is calculated once: a series repeats its own. */
  const known = new Map<string, string | null>();
  const pairOf = (day: string): string | null => {
    let pair = known.get(day);
    if (pair === undefined) {
      pair = plan.pairOf(day);
      known.set(day, pair);
    }
    return pair;
  };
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

  // A formula with `COMPARED` or `CHANGE` reads the other period before ordering and cutting this one (ADR
  // 0283): the date it is paired by and the rule are decided before the shape.
  const early =
    comparingFields(input.request.shape).size > 0
      ? beforeShaping(input, current, onlyCompared, read, pairOf)
      : null;
  const shaped = shapeCurrent(input, current, early?.period);
  const layout = layoutOf(input, shaped);
  const dates = layout.dimensions.filter((d) => isTime(d.column.type));
  const [date, otherDate] = dates;
  if (otherDate !== undefined) {
    throw comparisonProblem(path, "date_dimension_ambiguous", { names: dates.map((d) => d.name) });
  }
  assertRangeColumn(input, date?.name);
  if (early !== null && early.date !== date?.name) {
    throw new AppError("internal", "The comparison paired by another date");
  }
  const source = early?.source ?? onlyCompared(date?.name);

  const cut = shaped.restRow !== null || shaped.rows.length < shaped.rowsBeforeLimit;
  const { limit: _limit, ...unlimited } = input.request.shape ?? {};
  // What already looks at the other period is not calculated in it: it would have nothing to be
  // compared with.
  const comparing = comparingFields(input.request.shape);
  const stays = (ref: ShapeFieldRef) => !comparing.has(resolveField(ref, context));
  const { calculated, sort, ...plain } = unlimited;
  const kept = {
    ...plain,
    ...(calculated === undefined ? {} : { calculated: calculated.filter((c) => stays(c.name)) }),
    ...(sort === undefined ? {} : { sort: sort.filter((one) => stays(one.field)) }),
  };
  const wide: ShapeRequest = {
    ...input.request,
    ...(input.request.shape === undefined ? {} : { shape: kept }),
    slots: Object.fromEntries(
      Object.entries(input.request.slots).map(([slot, refs]) => [slot, refs.filter(stays)]),
    ),
    // The same columns that came out in the current one, and in the same order.
    keep: shaped.columns.flatMap((column) => (stays(column.name) ? [column.name] : [])),
  };
  const other = source === null ? null : shapeResult(source, wide, context);
  const position = new Map(other?.columns.map((column, at) => [column.name, at]));
  const at = (name: string): number => position.get(name) ?? -1;

  if (date !== undefined) {
    const pointsIn = (rows: readonly Row[], column: number) =>
      rows.map((row) => {
        const value = cell(row, column);
        return { value, point: read(value) };
      });
    assertDatesOfRange(input, date.name, pointsIn(shaped.rows, date.at), plan.current);
    // With scattered pairs, the rows were already left only in the calendar dates.
    if (other !== null && plan.fetch !== null) {
      assertDatesOfRange(input, date.name, pointsIn(other.rows, at(date.name)), plan.fetch);
    }
  }

  // Is the series by days? Only if every point, on both sides, is the beginning of its day. With a
  // formula that already read the other period, what was decided for it.
  const dayStarts = (rows: readonly Row[], column: number): boolean =>
    rows.every((row) => read(cell(row, column))?.dayStart !== false);
  const byDay =
    early?.byDay ??
    (date !== undefined &&
      dayStarts(shaped.rows, date.at) &&
      (other === null || dayStarts(other.rows, at(date.name))));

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
      const target = pair ? pairOf(point.date) : point.date;
      if (target === null) return null;
      if (pair) comparedWith = target;
      parts.push(timeKey(point, target, byDay));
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

  const restRow = shaped.restRow;
  if (restRow !== null) {
    const row = shaped.rows[restRow] ?? [];
    rows[restRow] = {
      comparedWith: null,
      values:
        source === null
          ? layout.measures.map((m) => uncompared(cell(row, m.at), "no_counterpart"))
          : restValues(row, source),
    };
  }

  /** The rest of the other period: its rows that are not in any of the groups that stayed. */
  function restValues(row: Row, from: Raw): ComparedValue[] {
    const sources = layout.dimensions.map((d) => from.columns.findIndex((c) => c.name === d.name));
    const left = from.rows.filter((candidate) => {
      const own = keyOf(
        sources.map((index) => cell(candidate, index)),
        false,
      );
      return own === null || !keptKeys.has(own.key);
    });
    const shape = input.request.shape ?? {};
    const skipped = wholeResultCalculations(shape.calculated ?? []);
    const calculated = (shape.calculated ?? []).filter((c) => !skipped.has(c.name));
    const wanted = layout.measures.map((m) => m.name).filter((name) => !skipped.has(name));
    const total = shapeResult(
      { ...from, rows: left },
      {
        shape: {
          ...(shape.filters === undefined ? {} : { filters: shape.filters }),
          // A single group with all. It has to be said: only with formulas, without measures, a
          // shape without grouping goes row by row, and there a summary is no good.
          groupBy: [],
          ...(shape.measures === undefined ? {} : { measures: shape.measures }),
          ...(calculated.length === 0 ? {} : { calculated }),
        },
        slots: {},
        keep: wanted,
      },
      context,
    );
    return compareRow(
      row,
      total.rows[0],
      (name) => total.columns.findIndex((c) => c.name === name),
      skipped,
    );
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
        currentDate: point === null ? null : currentDateOf(point.date),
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
    current: shaped,
    measures: layout.measures.map((m) => m.name),
    dimensions: layout.dimensions.map((d) => d.name),
    dateDimension: date?.name ?? null,
    rows,
    comparisonOnly,
  };
}
