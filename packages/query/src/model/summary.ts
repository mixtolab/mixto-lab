/**
 * Answering a statement with a summary instead of its detail (F5a task 7, ADR 0289).
 *
 * A summary declares which dataset it comes from, by which columns it groups and which count each
 * column brings (ADR 0275, point 7). The caller only offers it if it is up to date: if it came from
 * the same copy of the detail the question reads. Here it is decided whether it answers a
 * statement, and the answer has to be the same the detail would give:
 *
 * - Each column of the detail the statement reads comes out the same from the summary: one it
 *   groups by as is. A date cut by period serves only to cut by a period composed of its own, in
 *   the same zone and the same calendar, or to filter between edges of those periods.
 * - Each count comes from another: a sum, from the sum of its sums; a count, from the sum of its
 *   counts; the minimum and maximum, from the minimum and maximum; the average, from its sum and
 *   its count. What is not added (the distinct values of a column it does not group by) does not
 *   come out of a summary. Nor does the sum of a floating point column: it depends on the order it
 *   is added in, so adding sums gives another figure (ADR 0307).
 * - The summary takes nothing from whoever asks: its policy leaves them all the rows and columns.
 *
 * That what it declares is true was checked on saving its copy (`summary-check.ts`), with the same
 * reading of the declaration as here: what this module lets answer is what is compared there.
 *
 * What does not fit leaves the statement on the detail. If something not looked at before shows up
 * on building it, the building says so with `SummaryMiss` and the statement is built again with the
 * detail, before running anything with the summary.
 */
import type { CommonType } from "@mixto/connectors";
import { type DatasetColumn, type DatasetSummaryCut, decideAccess } from "@mixto/core";
import { isCalendarDate } from "../dates";
import type { SourceMeasure } from "../pushdown";
import type { Engine } from "./engine-context";
import type { Filter, MeasurePlan, Target } from "./fact";
import type { GroupRequest } from "./fact-query";
import { type ModelCalendarRules, type PeriodLevel, periodStart } from "./time";
import type { ModelSummary } from "./types";

/** The statement asked for something the summary does not have: it is built with the detail. */
export class SummaryMiss extends Error {
  constructor() {
    super("The summary does not answer this statement");
  }
}

/** How a column of the detail comes out of the summary. */
export type SummaryColumn =
  /**
   * It groups by it as is: in each row of the summary it is worth the same as in those of the
   * detail.
   */
  | { readonly kind: "same"; readonly column: string; readonly type: CommonType }
  /** It groups by the period it falls in: the first day of the period is what holds. */
  | {
      readonly kind: "periods";
      readonly column: string;
      readonly cut: Exclude<DatasetSummaryCut, { grain: "hour" }>;
    };

/** A count of the detail, written with columns of the summary. */
export interface SummaryMeasure {
  /** What is asked of the summary: one or two counts (the average). */
  readonly over: readonly { readonly agg: SourceMeasure["agg"]; readonly column: string }[];
}

/** A summary that answers a statement, and how each thing comes out of it. */
export interface SummaryPick {
  readonly summary: ModelSummary;
  /** By column name of the detail. */
  readonly columns: ReadonlyMap<string, SummaryColumn>;
  /**
   * Which count of the summary brings each `agg` over a column of the detail (`count_rows`, without a
   * column).
   */
  readonly counts: ReadonlyMap<string, string>;
  /** The summary's policy takes nothing from whoever asks, but it exists. */
  readonly governed: boolean;
}

export const countKey = (agg: string, source: string | null) => JSON.stringify([agg, source]);

/** The column of the summary that counts the detail rows of each group. */
export const rowsColumn = (pick: Pick<SummaryPick, "counts">): string | undefined =>
  pick.counts.get(countKey("count", null));

const EXACT: ReadonlySet<CommonType> = new Set(["integer", "decimal"]);

/**
 * What a summary declares, read against its own published columns. `null` if it cannot be used.
 */
export function readDeclaration(
  summary: Pick<ModelSummary, "summaryOf"> & {
    readonly columns: readonly Pick<DatasetColumn, "name" | "type">[];
  },
): Pick<SummaryPick, "columns" | "counts"> | null {
  const types = new Map<string, CommonType>();
  for (const column of summary.columns) {
    if (types.has(column.name)) return null;
    types.set(column.name, column.type);
  }
  const columns = new Map<string, SummaryColumn>();
  const counts = new Map<string, string>();
  for (const rule of summary.summaryOf.columns) {
    const type = types.get(rule.column);
    if (type === undefined) return null;
    if (rule.kind === "group") {
      if (columns.has(rule.source)) return null;
      if (rule.cut === null) columns.set(rule.source, { kind: "same", column: rule.column, type });
      // The first day of a period is a date. One by hour does not say in which zone its hour is.
      else if (rule.cut.grain !== "hour" && type === "date") {
        columns.set(rule.source, { kind: "periods", column: rule.column, cut: rule.cut });
      }
      continue;
    }
    const key = countKey(rule.kind, rule.source);
    if (!counts.has(key)) counts.set(key, rule.column);
  }
  return { columns, counts };
}

/**
 * The same columns, with the types of the summary: that way it is known whether the count comes out
 * the same.
 */
export function countFits(
  agg: SourceMeasure["agg"],
  detail: CommonType,
  own: CommonType | undefined,
): boolean {
  if (own === undefined) return false;
  switch (agg) {
    case "sum":
      // An exact sum comes from exact sums. An approximate one is not the same added in another order.
      return EXACT.has(detail) && EXACT.has(own);
    case "count":
    case "count_rows":
      return own === "integer";
    default:
      return own === detail;
  }
}

/** Whether the periods of the model's `level` are composed of those of the cut. */
export function fitsLevel(
  cut: SummaryColumn & { kind: "periods" },
  level: PeriodLevel,
  rules: ModelCalendarRules,
): boolean {
  const { cut: by } = cut;
  const quarters = (start: number) => (((start - rules.yearStartMonth) % 3) + 3) % 3 === 0;
  switch (by.grain) {
    case "day":
      return true;
    case "week":
      return level === "week" && by.weekStart === rules.weekStart;
    case "month":
      return level === "month" || level === "quarter" || level === "year";
    case "quarter":
      return (level === "quarter" || level === "year") && quarters(by.yearStartMonth);
    case "year":
      return level === "year" && by.yearStartMonth === rules.yearStartMonth;
  }
}

/** The calendar it was cut with: that of the cut, not that of the model. */
export function cutRules(cut: SummaryColumn & { kind: "periods" }): ModelCalendarRules {
  const { cut: by } = cut;
  return {
    weekStart: by.grain === "week" ? by.weekStart : 1,
    yearStartMonth: by.grain === "quarter" || by.grain === "year" ? by.yearStartMonth : 1,
  };
}

/**
 * Whether a filter over the date of the detail lets the same rows through if it looks at the
 * period: its edges are edges of the periods of the cut. A period of one day admits any day.
 */
export function fitsFilter(cut: SummaryColumn & { kind: "periods" }, filter: Filter): boolean {
  if (!("value" in filter)) return true;
  const values = Array.isArray(filter.value) ? filter.value : [filter.value];
  if (!values.every(isCalendarDate)) return false;
  const { grain } = cut.cut;
  if (grain === "day") return true;
  const rules = cutRules(cut);
  const start = (value: unknown) =>
    isCalendarDate(value) && periodStart(value, grain, rules) === value;
  const end = (value: unknown) => {
    if (!isCalendarDate(value)) return false;
    if (value === "9999-12-31") return true;
    const next = new Date(`${value}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    return start(next.toISOString().slice(0, 10));
  };
  switch (filter.op) {
    case "gte":
    case "lt":
      return start(filter.value);
    case "lte":
    case "gt":
      return end(filter.value);
    case "between":
      return start(values[0]) && end(values[1]);
    default:
      return false;
  }
}

/**
 * Whether the cut was made with the zone the model reads that date with: a date or a clock time,
 * without converting; a moment, with the model's zone.
 */
function sameZone(engine: Engine, table: string, column: string, cut: SummaryColumn): boolean {
  if (cut.kind !== "periods") return true;
  const { zone } = cut.cut;
  if (engine.columnType(table, column) === "date") return zone === null;
  const kind = engine.prepared.dateKind(table, column);
  if (kind === undefined) return false;
  return kind === "instant" ? zone === engine.zone : zone === null;
}

/** How the count of a measure comes out of the summary, or `null` if it does not. */
export function summaryMeasure(
  engine: Engine,
  pick: Pick<SummaryPick, "columns" | "counts" | "summary">,
  plan: MeasurePlan,
): SummaryMeasure | null {
  const { agg, value } = plan;
  if (plan.converts || plan.overTime !== undefined) return null;
  const typeOf = (column: string) => pick.summary.columns.find((one) => one.name === column)?.type;
  if (value === null) {
    if (agg !== "count_rows") return null;
    const column = pick.counts.get(countKey("count", null));
    if (column === undefined || !countFits("count_rows", "integer", typeOf(column))) return null;
    return { over: [{ agg: "sum", column }] };
  }
  if (value.kind !== "column" || value.day !== null) return null;
  // That of another table is read from it through the join, which the building checks.
  if (value.path.length > 0) {
    return agg === "min" || agg === "max" || agg === "count_distinct" ? { over: [] } : null;
  }
  const detail = engine.columnType(plan.table, value.column);
  const own = pick.columns.get(value.column);
  // The minimum, the maximum and the distinct values of a column it groups by are the same.
  if (own?.kind === "same" && (agg === "min" || agg === "max" || agg === "count_distinct")) {
    return { over: [] };
  }
  const from = (kind: "sum" | "count" | "min" | "max", as: SourceMeasure["agg"]) => {
    const column = pick.counts.get(countKey(kind, value.column));
    if (column === undefined || !countFits(kind, detail, typeOf(column))) return null;
    return { agg: as, column };
  };
  switch (agg) {
    case "sum": {
      const sum = from("sum", "sum");
      return sum === null ? null : { over: [sum] };
    }
    case "count": {
      const count = from("count", "sum");
      return count === null ? null : { over: [count] };
    }
    case "min":
    case "max": {
      const found = from(agg, agg);
      return found === null ? null : { over: [found] };
    }
    case "avg": {
      const sum = from("sum", "sum");
      const count = from("count", "sum");
      return sum === null || count === null ? null : { over: [sum, count] };
    }
    default:
      return null;
  }
}

/**
 * Whether a cut (`filter` null) or a filter of the statement comes out the same from the summary.
 * What goes through a relationship is checked by the building: the key of the join has to be there
 * as is.
 */
export function fitsTarget(
  engine: Engine,
  pick: Pick<SummaryPick, "columns">,
  table: string,
  target: Target | null,
  filter: Filter | null,
): boolean {
  if (target === null) return true;
  if (target.kind === "calendar") {
    if (target.date.path.length > 0) return true;
    // The calendar is reached through the day of the row: it has to be there as is.
    const own = pick.columns.get(target.date.column);
    return own?.kind === "same" && own.type === "date";
  }
  if (target.path.length > 0) return true;
  const own = pick.columns.get(target.column);
  if (own === undefined) return false;
  if (own.kind === "same") return true;
  if (!sameZone(engine, table, target.column, own)) return false;
  // A filter looks at the date of the row: it lets the same through if its edges are edges of the
  // periods.
  if (filter !== null) return fitsFilter(own, filter);
  // As a cut, only by a period composed of its own: as is it would give the first day.
  const rules = engine.prepared.model.time;
  return target.kind === "bucket" && rules !== undefined && fitsLevel(own, target.level, rules);
}

/** Whether the summary answers the whole statement, without looking at the data. */
function answers(
  engine: Engine,
  pick: Omit<SummaryPick, "governed">,
  request: GroupRequest,
): boolean {
  const { fact, plans } = request;
  const table = fact.table.name;
  if (plans.length === 0 || fact.table.definition.kind !== "rows" || fact.compared !== null) {
    return false;
  }
  // How many rows each group has: the "without data" warnings say it.
  if (!pick.counts.has(countKey("count", null))) return false;
  if (plans.some((plan) => plan.table !== table || summaryMeasure(engine, pick, plan) === null)) {
    return false;
  }
  for (const cut of fact.cuts) {
    if (!fitsTarget(engine, pick, table, cut.target, null)) return false;
  }
  for (const condition of fact.conditions) {
    if (condition.placed) return false;
    if (!fitsTarget(engine, pick, table, condition.target, condition.filter)) return false;
  }
  return true;
}

/** Whether the summary's policy leaves whoever asks all its rows and columns. */
function seesWhole(engine: Engine, summary: ModelSummary): boolean | "governed" {
  const { policy } = summary;
  const decision = decideAccess(policy, engine.prepared.input.subject);
  if (decision === null) return true;
  const whole =
    decision.rows.kind === "all" && decision.masked.length === 0 && decision.hidden.length === 0;
  return whole ? "governed" : false;
}

/**
 * The summary the statement is answered with, or `null` if it goes with the detail. Among those
 * that answer, the one with fewest rows.
 */
export function chooseSummary(engine: Engine, request: GroupRequest): SummaryPick | null {
  const { table } = request.fact;
  const offered = table.dataset?.summaries ?? [];
  if (offered.length === 0 || table.broken || request.plans.length === 0) return null;
  // The summary came from the copy of the detail: it only answers where that copy is read.
  const { place } = engine.use(table.name);
  if (!place.saved) return null;
  const { location } = place;
  const fitting: SummaryPick[] = [];
  for (const summary of offered) {
    if (summary.place.location !== location) continue;
    const sight = seesWhole(engine, summary);
    if (sight === false) continue;
    const declared = readDeclaration(summary);
    if (declared === null) continue;
    const read = { ...declared, summary };
    if (!answers(engine, read, request)) continue;
    fitting.push({ ...read, governed: sight === "governed" });
  }
  const byId = (a: SummaryPick, b: SummaryPick) =>
    a.summary.datasetId < b.summary.datasetId
      ? -1
      : a.summary.datasetId > b.summary.datasetId
        ? 1
        : 0;
  fitting.sort((a, b) => a.summary.rows - b.summary.rows || byId(a, b));
  return fitting[0] ?? null;
}
