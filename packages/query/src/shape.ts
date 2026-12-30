/**
 * The shape engine (F2 task 6, ADR 0160): it takes a result the query engine already delivered and
 * applies to it the operations the page document can name (ADR 0151, «Data binding»). It reads
 * nothing: it works on the columns and rows it receives, which already went through the access
 * decision of whoever asks (ADR 0032). Nor does it change them.
 *
 * The order is always this:
 *
 * 1. `filters`, over the rows of the result;
 * 2. `groupBy` (a date with a level, by the period it falls in) and `measures`; with `minimum`,
 *    the groups and figures of very few rows are taken out here;
 * 3. the calculated ones that do not look at a running total (the total of `share` is of all the rows
 *    that passed the filter, before the limit);
 * 4. `sort`; with `minimum` and without `sort`, the groups go by their keys, from smallest to
 *    largest;
 * 5. `limit`, and with `rest`, the rest row, calculated from the result rows and not from the groups:
 *    an average, a distinct count or a ratio are not added;
 * 6. the running totals and what comes out of them, over the rows as they were left;
 * 7. only the columns the widget uses are delivered (`slots`, `compare.measure` and `keep`).
 *
 * Inside it works with a table by columns (ADR 0189): one working row per group (or per row that
 * passed the filter), without copying the source rows. A grouping column or a result column is read
 * from its source row; a measure or a calculated one is stored in its column, with the numbers in a
 * `Float64Array`. Only at the end are the rows that travel built, with the columns that travel. The
 * order in which each value is calculated is the usual one (group by group, measure by measure), so a
 * result with a value off its type fails with the same error.
 *
 * It is synchronous and waits for no one. Its work is bounded by the rows of the result (which the
 * engine cuts at its limits) and by the operations the page schema lets one name.
 *
 * Nothing that arrives with a problem is ignored: a field that is not there, a type that does not fit
 * or a value off its type (it may come from the web address) is an error with its reason.
 */
import {
  type CommonType,
  type CommonValue,
  isCommonValue,
  type Row,
  toCommonValue,
} from "@mixto/connectors";
import {
  AppError,
  filterOperand,
  type GroupEntry,
  groupField,
  groupLevel,
  isAppError,
  orderDependentFields,
  type PageFieldRole,
  type PageShape,
} from "@mixto/core";
import type { Magnitude } from "@mixto/core/format";
import { type FormulaSummaryReader, type FormulaValue, readValue } from "@mixto/core/formula";
import type { ResultColumn } from "./access";
import { type PlacedDates, periodReader } from "./date-levels";
import { calendarDayIn, isCalendarDate } from "./dates";
import type { QueryResult } from "./execute";
import { type PackedCells, type PackedRows, packedCells } from "./packed-rows";
import {
  cellOfFormula,
  type FormulaField,
  type FormulaFields,
  type FormulaTotals,
  type GivenFormulas,
  givenTotals,
  prepareFormulas,
  rowCalculation,
  type ShapeFormulaContext,
  type ShapeNotice,
  startField,
  totalsOf,
} from "./shape-formulas";
import {
  addExact,
  averageExact,
  badValue,
  clockOf,
  compareExact,
  type Exact,
  finite,
  floatOf,
  formatExact,
  integerValue,
  type Ordering,
  orderingOf,
  parseExact,
  quotientExact,
  type Sortable,
  valueKey,
} from "./shape-values";

type PageFilter = NonNullable<PageShape["filters"]>[number];
type PageMeasure = NonNullable<PageShape["measures"]>[number];
type PageCalculated = NonNullable<PageShape["calculated"]>[number];

/**
 * The longest the list of `in` and `not_in` may be when it comes from a variable. A fixed one of
 * the document has up to 100 (ADR 0151); a chosen one may be longer, not endless.
 */
export const SHAPE_LIST_MAX = 10_000;

/** An output field, or the variable of type `field` that says which. */
export type ShapeFieldRef = string | { readonly kind: "variable"; readonly name: string };

/** What is asked of a result: a shape of the page (the main one or one of `extra`). */
export interface ShapeRequest {
  readonly shape?: PageShape | undefined;
  /** Slot → fields. Only the fields some slot, `compare` or `keep` name travel. */
  readonly slots: Readonly<Record<string, readonly ShapeFieldRef[]>>;
  /** Of the comparison, here only the measure compared against matters, which has to travel. */
  readonly compare?: { readonly against: { readonly kind: string; readonly field?: string } };
  /**
   * Other fields that have to travel: the chosen point of an interaction or those the widget
   * options name (ADR 0157). The caller takes them from the page, never from the request.
   */
  readonly keep?: readonly string[] | undefined;
  /**
   * What the source already calculated, when the delivered rows are not all those of the dataset
   * (ADR 0226). `shapeInSource` builds it; it never comes from the page or the request.
   */
  readonly given?: ShapeGiven | undefined;
  /**
   * How many rows there have to be behind what is delivered (ADR 0271). It is applied as soon as the
   * measures are there, before ordering and cutting: that way neither the order nor the limit says
   * anything of what is missing. The rest row does not gather it either: if a group is missing it does
   * not come out, and if a figure of some group is missing, its own goes null. Without `sort`, the
   * groups do not come out as the query delivers them, but by their keys: that order could follow a
   * value that is not delivered.
   */
  readonly minimum?: ShapeMinimum | undefined;
}

export interface ShapeMinimum {
  readonly rows: number;
  /**
   * The measure of the shape that counts the rows of the group. With fewer, the group does not come
   * out.
   */
  readonly groupRows: string;
  /** Measure → the one that counts the values it comes from. With fewer, it goes null. */
  readonly valueRows: Readonly<Record<string, string>>;
  /** With a measure that cannot be given, the whole group does not come out. */
  readonly whole: boolean;
}

/**
 * The period compared with, for `COMPARED` and `CHANGE` of the formulas (ADR 0283). `comparePeriod` builds
 * it, which is who knows with which date each date goes; it never comes from the page or the request.
 */
export interface ShapeComparedPeriod {
  /** Its rows, already only those of the comparison. The shape applies its same filters to them. */
  readonly input: Pick<QueryResult, "columns" | "rows">;
  /** Where its days go, if the shape groups the date by a level (ADR 0332). */
  readonly placed?: PlacedDates | undefined;
  /**
   * The key of a group by the values of its cuts `cuts` (positions of `groupBy`, in order). With
   * `pair`, that of the group of the other period a group of this one is compared with; `null`: it has
   * no pair.
   */
  readonly key: (
    values: readonly CommonValue[],
    cuts: readonly number[],
    pair: boolean,
  ) => string | null;
}

export interface ShapeGiven {
  /** The total of a field over all the rows, for `share`. */
  readonly totals?: Readonly<Record<string, CommonValue>> | undefined;
  /** The measures of the rest row, by name. Without rows outside the limit, it does not come. */
  readonly rest?: Readonly<Record<string, CommonValue>> | undefined;
  /** How many rows there were before `limit`, if those delivered are fewer. */
  readonly rowsBeforeLimit?: number | undefined;
  /**
   * What the source left out because of `minimum`: how many groups, and which measures some of them
   * lack.
   */
  readonly withheld?: { readonly groups: number; readonly measures: readonly string[] } | undefined;
  /** The rows are the first in the requested order: ordering and cutting them does not mislead. */
  readonly prefix?: boolean | undefined;
  /** The totals the formulas of a grouping shape ask for (ADR 0274). */
  readonly formulas?: GivenFormulas | undefined;
}

/** A variable of type `field`: what is chosen and the candidates the page declares. */
export interface ShapeFieldChoice {
  readonly value: unknown;
  readonly choices: readonly string[];
}

export interface ShapeContext {
  /** The workspace's zone: on it depends which day an instant falls on. */
  readonly timezone: string;
  /** The workspace's language: on it depends the order of text. */
  readonly locale: string;
  /**
   * The already resolved value of each variable a filter names (a date range is the pair
   * `[from, to]`). Not chosen (`null`, empty text or empty list), the filter is not applied.
   */
  readonly variables: Readonly<Record<string, unknown>>;
  /** The variables of type `field` that `slots` or `sort` name. */
  readonly fields?: Readonly<Record<string, ShapeFieldChoice>> | undefined;
  /** What the formulas ask for. Required if the shape has any: without it, it is a mistake of the caller. */
  readonly formulas?: ShapeFormulaContext | undefined;
  /**
   * The first day of the workspace's week, 1 Monday ... 7 Sunday. Required if the shape groups a date
   * by week (ADR 0332).
   */
  readonly weekStart?: number | undefined;
}

export type { ShapeFormulaContext };

export interface ShapedColumn {
  readonly name: string;
  readonly type: CommonType;
  /** `null` for a column of the result when the shape neither groups nor aggregates. */
  readonly role: PageFieldRole | null;
  /** It arrives empty because of the class of the column it comes from (ADR 0032). */
  readonly masked?: true;
  /** The currency or unit of a formula, if known: it comes from the columns it uses. */
  readonly magnitude?: Magnitude;
}

export interface ShapedResult {
  readonly columns: readonly ShapedColumn[];
  readonly rows: readonly Row[];
  /** Slot → the fields that occupy it, with the field variables already resolved. */
  readonly slots: Readonly<Record<string, readonly string[]>>;
  /**
   * Which row is the rest one, or `null`. Its grouping columns go as `null`, which a real group may
   * also have: that is why it is marked here, and the screen gives its name.
   */
  readonly restRow: number | null;
  /** How many rows there were before `limit`. */
  readonly rowsBeforeLimit: number;
  /**
   * Only with `minimum`: how many groups do not come out, and how many of these figures go null
   * because of it.
   */
  readonly withheld?: { readonly groups: number; readonly values: number };
  /** The result it comes from came cut: these rows are not all. */
  readonly truncated: boolean;
  /**
   * What there is to say of the formulas that travel, about the delivered rows. If there is nothing, it does
   * not come.
   */
  readonly notices?: readonly ShapeNotice[];
}

export type ShapeProblem =
  /** The field is not there (or whoever asks does not see it: they are not told apart). */
  | "unknown_field"
  /** The result brings two columns with that name: the rows go by position. */
  | "ambiguous_field"
  /** The shape would deliver two fields with the same name. */
  | "duplicate_field"
  /** The type of the column does not serve for that operation. */
  | "wrong_type"
  /**
   * A filter over a column that arrives empty: it would filter everything and give a false zero.
   */
  | "field_masked"
  | "unknown_variable"
  /** A filter or variable value that is not of the type of the column or of the operation. */
  | "invalid_value"
  /**
   * `rest` without `groupBy` or `measures`: it is not known how to join the columns of the rest.
   */
  | "rest_needs_measures"
  /** Sorting by a running total, which depends on the order. */
  | "sort_by_cumulative"
  /** A formula does not fit the real columns. `cause` and `path` say in what and where. */
  | "invalid_formula"
  /**
   * The result came cut and the shape needs all the rows: a total, an order or a limit over a part
   * would give a number or a list that look complete and are not.
   */
  | "truncated_input";

/**
 * Why a cut result could not be calculated at the source (ADR 0226). It goes in `details.cause`
 * next to `truncated_input`.
 */
export type SourceShapeCause =
  /** The source does not declare how to group (`dialect.grouping`). */
  | "source_cannot_group"
  /** The requested order is of text: the source does not order like the workspace's language. */
  | "order_not_in_source"
  /**
   * The query asks for an order and the source does not keep it on summarizing (`losesQueryOrder`).
   */
  | "query_order_not_kept"
  /** The minimum or maximum of a text, or counting or grouping a JSON value. */
  | "measure_not_in_source"
  /** A text filter by range, or of a date and time without any value to know its class with. */
  | "filter_not_in_source"
  /** The rest row with too many groups above, or grouped by a `float` number. */
  | "rest_not_in_source"
  /** More groups than the row cap, and the shape does not ask only for the first ones. */
  | "too_many_groups"
  /** The first ones tie in more rows than the cap. */
  | "too_many_ties"
  /**
   * A formula asks for something the source does not know how to do the same (`dialect.formulas`).
   */
  | "formula_not_in_source"
  /** The data changed between one query and the next of the same response. */
  | "source_changed"
  /** More `SELECT` one inside another than the source admits (`dialect.nestedSelects`). */
  | "too_nested";

export function shapeError(problem: ShapeProblem, details: Record<string, string> = {}): AppError {
  return new AppError("validation_failed", "The shape cannot be applied to this result", {
    details: { reason: "shape_not_applicable", problem, ...details },
  });
}

/** A value for each row of the source result, or of an already calculated column. */
type Cell = CommonValue;

/** The rows of the source result that go into a calculation, by their index. */
type RowSet = ArrayLike<number> & Iterable<number>;

/** A column of the working table: the value of each working row. */
interface WorkColumn {
  get(row: number): Cell;
}

/**
 * A column of the working table read from its source row: working row `row` is row `origin[row]` of
 * the result. It is a class, with `get` on the prototype, and not an object with its own closure:
 * the engine builds one per column on each call, and the review of a page calls it thousands of
 * times over many columns and almost no rows (`page-review-pool.test.ts`, ADR 0189).
 */
class SourceColumn implements WorkColumn {
  readonly #source: Source;
  readonly #index: number;
  readonly #origin: ArrayLike<number>;
  readonly #count: number;
  constructor(source: Source, index: number, origin: ArrayLike<number>, count: number) {
    this.#source = source;
    this.#index = index;
    this.#origin = origin;
    this.#count = count;
  }
  get(row: number): Cell {
    const at = row < this.#count ? (this.#origin[row] ?? -1) : -1;
    return at < 0 ? null : this.#source.cell(at, this.#index);
  }
}

/** Rows per each number of the presence mark: they fit in a V8 small integer (Smi). */
const PRESENT_BITS = 30;

/** An array of `length` zeros, built with `push`: V8 keeps it as a fast array, not as a dictionary. */
function zeros(length: number): number[] {
  const out: number[] = [];
  for (let at = 0; at < length; at += 1) out.push(0);
  return out;
}

/**
 * A column the engine calculates: a measure or a calculated one. It keeps the numbers in an array of
 * numbers only, which V8 keeps without a box per value, and a mark per row (one bit) of whether the
 * row already has a number; without a mark, the row is null. It moves to a list of values the first
 * time it receives something else (the text of an exact sum, the value of a `min` of texts), or a null
 * where there was already a number. It returns the same value it received. Everything lives on V8's
 * heap, so the thread's memory cap counts it (a `Float64Array` would be outside).
 *
 * When nobody is going to read it any more, it is released (`drop`): reading it afterwards is an
 * engine error, not a null.
 */
class StoredColumn implements WorkColumn {
  readonly #length: number;
  #numbers: number[] | undefined;
  #present: number[] | undefined;
  #cells: Cell[] | undefined;
  #dropped = false;

  constructor(length: number) {
    this.#length = length;
    this.#numbers = zeros(length);
    this.#present = zeros(Math.ceil(length / PRESENT_BITS));
  }

  get(row: number): Cell {
    if (this.#dropped) throw new Error("The shape engine read a column it had let go");
    if (this.#cells !== undefined) return this.#cells[row] ?? null;
    const word = this.#present?.[Math.floor(row / PRESENT_BITS)] ?? 0;
    return (word >> (row % PRESENT_BITS)) & 1 ? (this.#numbers?.[row] ?? null) : null;
  }

  set(row: number, value: Cell): void {
    if (this.#dropped) throw new Error("The shape engine wrote a column it had let go");
    const numbers = this.#numbers;
    const present = this.#present;
    if (this.#cells === undefined && numbers !== undefined && present !== undefined) {
      const word = Math.floor(row / PRESENT_BITS);
      const bit = 1 << (row % PRESENT_BITS);
      const had = ((present[word] ?? 0) & bit) !== 0;
      if (typeof value === "number") {
        numbers[row] = value;
        present[word] = (present[word] ?? 0) | bit;
        return;
      }
      if (value === null && !had) return;
    }
    if (this.#cells === undefined) {
      const cells: Cell[] = [];
      for (let at = 0; at < this.#length; at += 1) cells.push(this.get(at));
      this.#cells = cells;
      this.#numbers = undefined;
      this.#present = undefined;
    }
    this.#cells[row] = value;
  }

  drop(): void {
    this.#dropped = true;
    this.#numbers = undefined;
    this.#present = undefined;
    this.#cells = undefined;
  }
}

interface Column {
  readonly name: string;
  readonly type: CommonType;
  readonly role: PageFieldRole | null;
  readonly masked: boolean;
}

const isNumeric = (type: CommonType): boolean =>
  type === "integer" || type === "decimal" || type === "float";

const cellAt = (row: Row, index: number): Cell => row[index] ?? null;

// ── The result columns ─────────────────────────────────────────────────────────

/** The index of each column by its exact name; `null` if the name repeats. */
function indexByName(columns: readonly ResultColumn[]): ReadonlyMap<string, number | null> {
  const out = new Map<string, number | null>();
  columns.forEach((column, index) => {
    out.set(column.name, out.has(column.name) ? null : index);
  });
  return out;
}

/**
 * What the engine reads of the result: how many rows it has and each cell, by row and column. The
 * cells come from the rows (`rowCells`) or from the table by columns they travel to the shape thread
 * with (`packedCells`, ADR 0189): both give the same as `row[index] ?? null`.
 */
interface Source {
  readonly columns: readonly ResultColumn[];
  readonly count: number;
  cell(at: number, index: number): Cell;
  column(name: string): { index: number; type: CommonType; masked: boolean };
}

const rowCells = (rows: readonly Row[]): PackedCells => ({
  count: rows.length,
  cell: (at, index) => cellAt(rows[at] ?? [], index),
});

function sourceOf(columns: readonly ResultColumn[], cells: PackedCells): Source {
  const names = indexByName(columns);
  return {
    columns,
    count: cells.count,
    cell: cells.cell,
    column(name) {
      const index = names.get(name);
      if (index === null) throw shapeError("ambiguous_field", { field: name });
      const column = index === undefined ? undefined : columns[index];
      if (index === undefined || column === undefined) {
        throw shapeError("unknown_field", { field: name });
      }
      return { index, type: column.type, masked: column.masked === true };
    },
  };
}

// ── 1. Filters ─────────────────────────────────────────────────────────────────────────

type Test = (value: Cell) => boolean;

/**
 * Compares the value of a row with a value of the filter: it returns how the row stands with
 * respect to that value (less, equal or greater). `null` is a filter value that is not of that
 * type.
 */
type Against = (cell: NonNullable<Cell>) => number;

function exactOperand(raw: unknown): Exact | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return null;
  } else if (typeof raw !== "string" || !/^-?\d+(?:\.\d+)?$/.test(raw) || raw.length > 1002) {
    return null;
  }
  try {
    const text = toCommonValue("decimal", raw);
    return text === null ? null : parseExact("decimal", text);
  } catch (error) {
    if (isAppError(error)) return null;
    throw error;
  }
}

interface FilterTools {
  readonly collator: Intl.Collator;
  /** The day an instant falls on, in the workspace's zone. It is built only if needed. */
  day(instant: string): string;
  /**
   * Fails now if the workspace's zone does not exist: without this, it would only fail on reaching a nearby
   * instant.
   */
  checkZone(): void;
  /** The instant, in milliseconds. The last row read is remembered: several filters look at it. */
  epoch(instant: string): number;
}

const DAY_MS = 86_400_000;

/** Before every date and after every date, as text. */
const BEFORE_CALENDAR = "0000-00-00";
const AFTER_CALENDAR = "9999-99-99";

function filterTools(context: ShapeContext, collator: Intl.Collator): FilterTools {
  let calendar: ((instant: Date) => string) | undefined;
  const known = new Map<string, string>();
  let lastCell = "";
  let lastEpoch = 0;
  return {
    collator,
    checkZone() {
      calendar ??= calendarDayIn(context.timezone);
    },
    epoch(instant) {
      if (instant === lastCell) return lastEpoch;
      const moment = Date.parse(`${instant.slice(0, 19)}Z`);
      if (Number.isNaN(moment)) throw badValue("datetime");
      lastCell = instant;
      lastEpoch = moment;
      return moment;
    },
    day(instant) {
      // The day is asked once per distinct second: the fraction does not change it.
      const key = instant.slice(0, 19);
      let day = known.get(key);
      if (day === undefined) {
        calendar ??= calendarDayIn(context.timezone);
        const moment = new Date(`${key}Z`);
        if (Number.isNaN(moment.getTime())) throw badValue("datetime");
        try {
          day = calendar(moment);
        } catch (error) {
          if (!isAppError(error) || error.details.reason !== "date_out_of_range") throw error;
          // In the workspace's zone, the instant falls before year 1 or after 9999.
          day = moment.getUTCFullYear() < 5000 ? BEFORE_CALENDAR : AFTER_CALENDAR;
        }
        known.set(key, day);
      }
      return day;
    },
  };
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function operandOf(type: CommonType, raw: unknown, tools: FilterTools): Against | null {
  switch (type) {
    case "integer":
    case "decimal": {
      const operand = exactOperand(raw);
      return operand === null ? null : (cell) => compareExact(parseExact(type, cell), operand);
    }
    case "float": {
      const number = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
      return typeof number === "number" && Number.isFinite(number)
        ? (cell) => floatOf(cell) - number
        : null;
    }
    case "boolean":
      return typeof raw === "boolean" ? (cell) => Number(cell) - Number(raw) : null;
    case "text":
      if (typeof raw !== "string") return null;
      return (cell) => {
        if (typeof cell !== "string") throw badValue(type);
        // Equal is equal letter by letter; the language only says which goes first.
        return cell === raw ? 0 : tools.collator.compare(cell, raw) || compareText(cell, raw);
      };
    case "date":
      if (!isCalendarDate(raw)) return null;
      return (cell) => {
        if (typeof cell !== "string") throw badValue(type);
        return compareText(cell, raw);
      };
    case "time":
      if (typeof raw !== "string" || !isCommonValue("time", raw)) return null;
      return (cell) => {
        if (typeof cell !== "string") throw badValue(type);
        return compareText(cell, raw);
      };
    case "datetime": {
      // With a date alone the whole day is compared: "up to the 31st" includes all of the 31st. An
      // instant falls on whatever day it is in the workspace's zone; a clock time, on its own.
      if (isCalendarDate(raw)) {
        // No zone is more than a day apart from universal time: an instant more than a day before
        // the start of that day in UTC falls on an earlier day, and more than two after, on a later
        // one. Only those in between ask for the exact day in the zone (ADR 0175).
        const start = Date.parse(`${raw}T00:00:00Z`);
        tools.checkZone();
        return (cell) => {
          if (typeof cell !== "string") throw badValue(type);
          if (!cell.endsWith("Z")) return compareText(cell.slice(0, 10), raw);
          const moment = tools.epoch(cell);
          if (moment < start - DAY_MS) return -1;
          if (moment >= start + 2 * DAY_MS) return 1;
          return compareText(tools.day(cell), raw);
        };
      }
      if (typeof raw !== "string" || !isCommonValue("datetime", raw)) return null;
      const instant = raw.endsWith("Z");
      return (cell) => {
        if (typeof cell !== "string") throw badValue(type);
        // An instant and a clock time without zone are not compared.
        if (cell.endsWith("Z") !== instant) throw shapeError("invalid_value");
        return compareText(clockOf(cell), clockOf(raw));
      };
    }
    case "json":
    case "binary":
      return null;
  }
}

/**
 * Whether the value of a row is equal to one of the list, without walking it on each row. Each
 * value is checked the same as in `eq` (`operand`), and two values are equal if their key is
 * (`valueKey`). In a `datetime`, a date alone holds for its whole day.
 */
function membership(
  type: CommonType,
  values: readonly unknown[],
  operand: (value: unknown) => Against,
  tools: FilterTools,
): (cell: NonNullable<Cell>) => boolean {
  const exact = new Set<string | null>();
  const days = new Set<string>();
  let instant: boolean | undefined;
  for (const raw of values) {
    operand(raw);
    if (type === "datetime" && isCalendarDate(raw)) {
      days.add(raw);
    } else if (type === "integer" || type === "decimal") {
      exact.add(valueKey("decimal", toCommonValue("decimal", raw)));
    } else if (type === "float") {
      exact.add(valueKey(type, finite(Number(raw))));
    } else {
      if (type === "datetime") instant = String(raw).endsWith("Z");
      exact.add(String(raw));
    }
  }
  return (cell) => {
    if (type !== "datetime") return exact.has(valueKey(type, cell));
    if (typeof cell !== "string") throw badValue(type);
    if (instant !== undefined && cell.endsWith("Z") !== instant) {
      throw shapeError("invalid_value");
    }
    if (days.size > 0 && days.has(cell.endsWith("Z") ? tools.day(cell) : cell.slice(0, 10))) {
      return true;
    }
    return exact.has(cell);
  };
}

/** The test of a filter over its column, or `null` if it is not applied. */
function filterTest(
  filter: PageFilter,
  type: CommonType,
  context: ShapeContext,
  tools: FilterTools,
): Test | null {
  if (!("value" in filter)) {
    return filter.op === "is_null" ? (value) => value === null : (value) => value !== null;
  }
  const { field, op } = filter;
  if (filter.value.kind === "variable") {
    const { name } = filter.value;
    if (!Object.hasOwn(context.variables, name)) {
      throw shapeError("unknown_variable", { variable: name });
    }
  }
  const chosen = filterOperand(filter.value, context.variables);
  if (chosen === null) return null;
  const raw = chosen.value;
  if (type === "json" || type === "binary") throw shapeError("wrong_type", { field });
  const operand = (value: unknown): Against => {
    const against = operandOf(type, value, tools);
    if (against === null) throw shapeError("invalid_value", { field });
    return against;
  };
  // A null meets no comparison, not `ne` or `not_in` either: as in SQL.
  const present =
    (test: (value: NonNullable<Cell>) => boolean): Test =>
    (value) =>
      value !== null && test(value);
  switch (op) {
    case "eq":
    case "ne":
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const against = operand(raw);
      const keeps: Record<typeof op, (order: number) => boolean> = {
        eq: (order) => order === 0,
        ne: (order) => order !== 0,
        gt: (order) => order > 0,
        gte: (order) => order >= 0,
        lt: (order) => order < 0,
        lte: (order) => order <= 0,
      };
      return present((value) => keeps[op](against(value)));
    }
    case "in":
    case "not_in": {
      if (!Array.isArray(raw) || raw.length > SHAPE_LIST_MAX) {
        throw shapeError("invalid_value", { field });
      }
      const inside = membership(type, raw, operand, tools);
      return present(op === "in" ? inside : (value) => !inside(value));
    }
    case "between": {
      if (!Array.isArray(raw) || raw.length !== 2) throw shapeError("invalid_value", { field });
      const from = operand(raw[0]);
      const to = operand(raw[1]);
      return present((value) => from(value) >= 0 && to(value) <= 0);
    }
  }
}

/** The indexes of the rows that pass all the filters, in the order of the result. */
function filterRows(
  source: Source,
  shape: PageShape | undefined,
  context: ShapeContext,
  collator: Intl.Collator,
): number[] {
  const tools = filterTools(context, collator);
  const tests: { index: number; passes: Test }[] = [];
  for (const filter of shape?.filters ?? []) {
    const column = source.column(filter.field);
    const passes = filterTest(filter, column.type, context, tools);
    if (passes === null) continue;
    if (column.masked) throw shapeError("field_masked", { field: filter.field });
    tests.push({ index: column.index, passes });
  }
  const kept: number[] = [];
  for (let at = 0; at < source.count; at += 1) {
    if (tests.every(({ index, passes }) => passes(source.cell(at, index)))) kept.push(at);
  }
  return kept;
}

// ── 2. Group and aggregate ───────────────────────────────────────────────────────────────

/** A column the shape groups by, and where the engine reads it. */
interface GroupKey {
  readonly name: string;
  readonly index: number;
  readonly type: CommonType;
  readonly masked: boolean;
}

/**
 * The columns a shape groups by. A date with a level is read from a column the result does not have:
 * the period of each row, as its first day (ADR 0332). Filters, measures and formulas go on reading
 * the date as it is. `placed` says that these rows are of the other period of a comparison.
 */
function groupingOf(
  raw: Source,
  groupBy: readonly GroupEntry[],
  context: ShapeContext,
  placed: PlacedDates | undefined,
): { readonly source: Source; readonly keys: readonly GroupKey[] } {
  const width = raw.columns.length;
  const derived: ((at: number) => Cell)[] = [];
  const keys = groupBy.map((entry): GroupKey => {
    const name = groupField(entry);
    const column = raw.column(name);
    const level = groupLevel(entry);
    if (level === null) return { name, ...column };
    if (column.type !== "date" && column.type !== "datetime") {
      throw shapeError("wrong_type", { field: name });
    }
    const own = placed?.field === name ? placed.day : undefined;
    const period = periodReader(level, context, own);
    // By row: the engine reads a key more than once, and a period is read from the text of its date.
    const known: (Cell | undefined)[] = [];
    const index = width + derived.length;
    derived.push((at) => {
      let value = known[at];
      if (value === undefined) {
        value = period(raw.cell(at, column.index));
        known[at] = value;
      }
      return value;
    });
    return { name, index, type: "date", masked: column.masked };
  });
  if (derived.length === 0) return { source: raw, keys };
  const source: Source = {
    ...raw,
    cell: (at, index) =>
      index < width ? raw.cell(at, index) : (derived[index - width]?.(at) ?? null),
  };
  return { source, keys };
}

/** A measure over a set of rows of the result. */
interface Aggregate {
  readonly column: Column;
  of(rows: RowSet): Cell;
}

/** The `float` sum with compensation (Neumaier): it does not depend on large partial sums. */
function sumFloats(values: Iterable<number>): number {
  let sum = 0;
  let lost = 0;
  for (const value of values) {
    const next = sum + value;
    lost += Math.abs(sum) >= Math.abs(value) ? sum - next + value : value - next + sum;
    sum = next;
  }
  return Number.isFinite(sum) ? sum + lost : sum;
}

/** Reads the numbers of a column only once, for all the measures and groups that use it. */
function numberReader(source: Source) {
  const exact = new Map<number, (Exact | null | undefined)[]>();
  return (index: number, type: CommonType) => {
    let parsed = exact.get(index);
    if (parsed === undefined) {
      parsed = new Array<Exact | null | undefined>(source.count);
      exact.set(index, parsed);
    }
    const known = parsed;
    return (at: number): Exact | null => {
      let value = known[at];
      if (value === undefined) {
        const cell = source.cell(at, index);
        value = cell === null ? null : parseExact(type, cell);
        known[at] = value;
      }
      return value;
    };
  };
}

type NumberReader = ReturnType<typeof numberReader>;

/** The non-null values of a column in those rows. */
function* present(source: Source, index: number, rows: RowSet) {
  for (const at of rows) {
    const value = source.cell(at, index);
    if (value !== null) yield value;
  }
}

/** The exact sum of those rows and how many brought a value. */
function exactSum(read: (at: number) => Exact | null, rows: RowSet) {
  let sum: Exact = { coefficient: 0n, scale: 0 };
  let count = 0;
  for (const at of rows) {
    const value = read(at);
    if (value === null) continue;
    sum = addExact(sum, value);
    count += 1;
  }
  return { sum, count };
}

/** An exact sum as it travels in the type of its column. */
const exactCell = (type: CommonType, value: Exact): Cell =>
  type === "integer" ? integerValue(value.coefficient) : formatExact(value);

/** The sum of a numeric column in those rows; `null` if none brings a value, as in SQL. */
function sumOf(
  source: Source,
  numbers: NumberReader,
  index: number,
  type: CommonType,
  rows: RowSet,
): Cell {
  if (type === "float") {
    const values = Array.from(present(source, index, rows), floatOf);
    return values.length === 0 ? null : finite(sumFloats(values));
  }
  const { sum, count } = exactSum(numbers(index, type), rows);
  return count === 0 ? null : exactCell(type, sum);
}

/** The sum of an already calculated column, with the same calculation as `sumOf`. */
function sumCells(type: CommonType, rows: readonly number[], cell: (row: number) => Cell): Cell {
  const values = rows.map(cell).filter((value) => value !== null);
  if (values.length === 0) return null;
  if (type === "float") return finite(sumFloats(values.map(floatOf)));
  const zero: Exact = { coefficient: 0n, scale: 0 };
  return exactCell(
    type,
    values.reduce((sum: Exact, value) => addExact(sum, parseExact(type, value)), zero),
  );
}

function aggregateOf(
  measure: PageMeasure,
  source: Source,
  numbers: NumberReader,
  collator: Intl.Collator,
): Aggregate {
  const column = (type: CommonType, masked = false): Column => ({
    name: measure.name,
    type,
    role: "measure",
    masked,
  });
  if (measure.agg === "count_rows") {
    return { column: column("integer"), of: (rows) => rows.length };
  }
  const { index, type, masked } = source.column(measure.field);
  const wrongType = () => shapeError("wrong_type", { field: measure.field });
  // A column that arrives empty because of permissions does not give a zero: there is no measure
  // (ADR 0032).
  const result = (out: CommonType, of: Aggregate["of"]): Aggregate => ({
    column: column(out, masked),
    of: masked ? () => null : of,
  });
  switch (measure.agg) {
    case "count":
      return result("integer", (rows) => {
        let count = 0;
        for (const at of rows) if (source.cell(at, index) !== null) count += 1;
        return count;
      });
    case "count_distinct":
      return result("integer", (rows) => {
        const seen = new Set<string | null>();
        for (const value of present(source, index, rows)) seen.add(valueKey(type, value));
        return seen.size;
      });
    case "sum":
      if (!isNumeric(type)) throw wrongType();
      return result(type, (rows) => sumOf(source, numbers, index, type, rows));
    case "avg": {
      if (!isNumeric(type)) throw wrongType();
      if (type === "float") {
        return result("float", (rows) => {
          const values = Array.from(present(source, index, rows), floatOf);
          return values.length === 0 ? null : finite(sumFloats(values) / values.length);
        });
      }
      return result("decimal", (rows) => {
        const { sum, count } = exactSum(numbers(index, type), rows);
        return count === 0 ? null : formatExact(averageExact(sum, count));
      });
    }
    case "min":
    case "max": {
      const ordering = orderingOf(type, collator);
      if (ordering === null) throw wrongType();
      const wanted = measure.agg === "min" ? -1 : 1;
      return result(type, (rows) => {
        let best: Cell = null;
        let bestKey: Sortable | undefined;
        for (const value of present(source, index, rows)) {
          const key = ordering.prepare(value);
          if (bestKey === undefined || Math.sign(ordering.compare(key, bestKey)) === wanted) {
            best = value;
            bestKey = key;
          }
        }
        return best;
      });
    }
  }
}

/** The groups, in the order their first row appears. */
interface Groups {
  readonly count: number;
  /** The first source row of each group. */
  readonly first: Int32Array;
  /** The group of each row that passed the filter, by its place among them. */
  readonly groupOf: Int32Array;
  /** The source rows of a group, in the order of the result. */
  of(group: number): RowSet;
}

/**
 * Two rows go to the same group if, and only if, the key (`valueKey`) of each grouping column is the
 * same. Each key is changed for its number inside its column, and the group is looked up by those
 * numbers: no text per group is kept that repeats the values of the row. The rows of all the groups
 * go in a single `Int32Array`, each group in its piece.
 */
function groupRows(
  source: Source,
  keys: readonly { index: number; type: CommonType }[],
  rows: readonly number[],
): Groups {
  const ids = keys.map(() => new Map<string | null, number>());
  const byIds = new Map<string, number>();
  const groupOf = new Int32Array(rows.length);
  const first: number[] = [];
  rows.forEach((at, position) => {
    const numbers = keys.map((k, j) => {
      const key = valueKey(k.type, source.cell(at, k.index));
      const seen = ids[j];
      if (seen === undefined) return 0;
      let id = seen.get(key);
      if (id === undefined) {
        id = seen.size;
        seen.set(key, id);
      }
      return id;
    });
    // With a single column, its number already is that of the group: both count by order of
    // appearance.
    const composite = numbers.length === 1 ? undefined : numbers.join(",");
    let group = composite === undefined ? (numbers[0] ?? 0) : byIds.get(composite);
    if (group === undefined) {
      group = first.length;
      byIds.set(composite ?? "", group);
    }
    if (group === first.length) first.push(at);
    groupOf[position] = group;
  });
  const starts = new Int32Array(first.length + 1);
  for (const group of groupOf) starts[group + 1] = (starts[group + 1] ?? 0) + 1;
  for (let group = 0; group < first.length; group += 1) {
    starts[group + 1] = (starts[group + 1] ?? 0) + (starts[group] ?? 0);
  }
  const members = new Int32Array(rows.length);
  const next = starts.slice(0, first.length);
  groupOf.forEach((group, position) => {
    const at = next[group] ?? 0;
    members[at] = rows[position] ?? 0;
    next[group] = at + 1;
  });
  return {
    count: first.length,
    first: Int32Array.from(first),
    groupOf,
    of: (group) => members.subarray(starts[group] ?? 0, starts[group + 1] ?? 0),
  };
}

// ── 3 and 6. Calculated ──────────────────────────────────────────────────────────────────

/** The number of an already calculated value, to divide it. `null` if it is null. */
function numberOf(type: CommonType, value: Cell): Exact | number | null {
  if (value === null) return null;
  return type === "float" ? floatOf(value) : parseExact(type, value);
}

const asNumber = (value: Exact | number): number =>
  typeof value === "number" ? value : Number(formatExact(value));

/** `a / b`. `null` if either is missing or if `b` is zero. */
function divide(a: Exact | number | null, b: Exact | number | null): number | null {
  if (a === null || b === null) return null;
  if (typeof a !== "number" && typeof b !== "number") return quotientExact(a, b);
  return finite(asNumber(a) / asNumber(b));
}

/**
 * The running total of a column, row by row. A null adds nothing, and before the first value it is
 * null.
 */
function runningSum(type: CommonType, values: readonly Cell[]): Cell[] {
  if (type === "float") {
    let sum: number | null = null;
    let lost = 0;
    return values.map((cell) => {
      if (cell !== null) {
        const value = floatOf(cell);
        const before: number = sum ?? 0;
        const next: number = before + value;
        lost += Math.abs(before) >= Math.abs(value) ? before - next + value : value - next + before;
        sum = next;
      }
      return sum === null ? null : finite(sum + lost);
    });
  }
  let sum: Exact | null = null;
  return values.map((cell) => {
    if (cell !== null) {
      const value = parseExact(type, cell);
      sum = sum === null ? value : addExact(sum, value);
    }
    return sum === null ? null : exactCell(type, sum);
  });
}

// ── The engine ───────────────────────────────────────────────────────────────────────────

function collatorOf(locale: string): Intl.Collator {
  try {
    return new Intl.Collator(locale);
  } catch {
    throw new AppError("internal", "The workspace language is not a valid locale", {
      details: { reason: "invalid_locale" },
    });
  }
}

export function resolveField(ref: ShapeFieldRef, context: ShapeContext): string {
  if (typeof ref === "string") return ref;
  const choice =
    context.fields && Object.hasOwn(context.fields, ref.name)
      ? context.fields[ref.name]
      : undefined;
  if (choice === undefined) throw shapeError("unknown_variable", { variable: ref.name });
  // The value may come from the web address: only a candidate of the page is good.
  if (typeof choice.value !== "string" || !choice.choices.includes(choice.value)) {
    throw shapeError("invalid_value", { variable: ref.name });
  }
  return choice.value;
}

/** All the rows in a single group, which is there even if there is none. */
const oneGroup = (rows: readonly number[]): Groups => ({
  count: 1,
  first: Int32Array.of(rows[0] ?? -1),
  groupOf: new Int32Array(rows.length),
  of: () => rows,
});

/** The problem of a formula, with the name of the field that brings it. */
const formulaFieldError: Parameters<typeof prepareFormulas>[0]["problem"] = (field, problem) => {
  switch (problem.kind) {
    case "unknown_field":
    case "wrong_type":
      return shapeError(problem.kind, { field: problem.name });
    case "unknown_variable":
    case "invalid_value":
      return shapeError(problem.kind, { field, variable: problem.name });
    case "formula":
      return shapeError("invalid_formula", { field, cause: problem.reason, path: problem.path });
  }
};

/**
 * The formulas of a shape, checked against the dataset columns. `measures` gives the type with which each
 * measure of the shape comes out. `null` if it has none.
 */
export function formulasOf(
  shape: PageShape | undefined,
  columns: readonly ResultColumn[],
  measures: ReadonlyMap<string, { readonly type: CommonType; readonly masked: boolean }>,
  context: ShapeContext,
  compared = false,
): FormulaFields | null {
  if (!shape?.calculated?.some((one) => one.op === "formula")) return null;
  const names = indexByName(columns);
  return prepareFormulas({
    calculated: shape.calculated,
    aggregated: shape.groupBy !== undefined || shape.measures !== undefined,
    groupBy: shape.groupBy?.map(groupField) ?? [],
    measures: shape.measures ?? [],
    column: (name) => {
      const index = names.get(name);
      if (index === null) throw shapeError("ambiguous_field", { field: name });
      const column = index === undefined ? undefined : columns[index];
      return column === undefined ? null : { type: column.type, masked: column.masked === true };
    },
    output: (name) => measures.get(name) ?? null,
    timezone: context.timezone,
    values: context.variables,
    context: context.formulas,
    problem: formulaFieldError,
    compared,
  });
}

/**
 * The totals of the formulas in the other period, and with which group of it each group of this one
 * goes.
 */
interface ComparedTotals {
  /** Those of the pair of a group of this period, by the values of its cuts. */
  readonly group: (values: readonly CommonValue[]) => FormulaSummaryReader;
  /** Those of all its rows. */
  readonly all: FormulaSummaryReader;
  /** Those of the rows that are not of the pair of any of those groups: the rest row. */
  readonly rest: (kept: readonly (readonly CommonValue[])[]) => FormulaSummaryReader;
}

/**
 * Counts the groupings of `COMPARED` and `CHANGE` over the rows of the other period, with the same
 * filters, cuts and measures of the shape (ADR 0283). Each grouping is looked up by its key: a
 * `TOTAL` that leaves out a cut has its value even if the whole group is not in the other period.
 */
function comparedTotals(
  period: ShapeComparedPeriod,
  prepared: FormulaFields,
  shape: PageShape | undefined,
  context: ShapeContext,
  collator: Intl.Collator,
): ComparedTotals {
  const raw = sourceOf(period.input.columns, rowCells(period.input.rows));
  const kept = filterRows(raw, shape, context, collator);
  const { source, keys } = groupingOf(raw, shape?.groupBy ?? [], context, period.placed);
  const numbers = numberReader(source);
  const aggregates = new Map(
    (shape?.measures ?? []).map((m) => [m.name, aggregateOf(m, source, numbers, collator)]),
  );
  const byCuts = new Map<string, Groups>();
  const groupsOf = (cuts: readonly number[]): Groups => {
    const id = cuts.join(",");
    let found = byCuts.get(id);
    if (found === undefined) {
      found =
        cuts.length === 0
          ? oneGroup(kept)
          : groupRows(
              source,
              cuts.flatMap((at) => keys[at] ?? []),
              kept,
            );
      byCuts.set(id, found);
    }
    return found;
  };
  const allCuts = keys.map((_, at) => at);
  const own = groupsOf(allCuts);
  let outside: readonly number[] = [];
  const measure = (name: string, rows: RowSet): FormulaValue => {
    const aggregate = aggregates.get(name);
    if (aggregate === undefined) throw new AppError("internal", "The measure is not in the shape");
    return readValue(aggregate.of(rows), aggregate.column.type);
  };
  const totals = totalsOf({
    prepared,
    rows: kept,
    own,
    groupBy: groupsOf,
    column: (name) => {
      const { index, type } = source.column(name);
      return (row) => readValue(source.cell(row, index), type);
    },
    measure,
    ownMeasure: (name, group) => measure(name, group === "rest" ? outside : own.of(group)),
    compared: true,
  });
  const valuesOf = (row: number, cuts: readonly number[]) =>
    cuts.map((at) => {
      const key = keys[at];
      return key === undefined || row < 0 ? null : source.cell(row, key.index);
    });
  /** For each grouping of the other period, the group of each key. */
  const places = prepared.plan.groupings.map(({ compared, cuts }) => {
    if (!compared) return null;
    const groups = groupsOf(cuts);
    const byKey = new Map<string, number>();
    for (let group = 0; group < groups.count; group += 1) {
      const key = period.key(valuesOf(groups.first[group] ?? -1, cuts), cuts, false);
      if (key === null) continue;
      if (byKey.has(key)) throw new AppError("internal", "Two groups of the period share a key");
      byKey.set(key, group);
    }
    return { cuts, byKey };
  });
  const pick = (values: readonly CommonValue[], cuts: readonly number[]) =>
    cuts.map((at) => values[at] ?? null);
  return {
    all: totals.all,
    group: (values) => (at, summary) => {
      const place = places[at];
      if (place === null || place === undefined) {
        throw new AppError("internal", "That total is not of the compared period");
      }
      const key = period.key(pick(values, place.cuts), place.cuts, true);
      // Without a pair (29 February against a year without it) there is nothing to compare with:
      // empty.
      if (key === null) return null;
      const group = place.byKey.get(key);
      // With a pair and without rows, each total is that of no row: counting gives zero.
      return group === undefined
        ? totals.none(at, summary)
        : totals.inGrouping(at, group)(at, summary);
    },
    rest: (staying) => {
      const taken = new Set(staying.flatMap((values) => period.key(values, allCuts, true) ?? []));
      const excluded: number[] = [];
      const members: number[] = [];
      for (let group = 0; group < own.count; group += 1) {
        const key = period.key(valuesOf(own.first[group] ?? -1, allCuts), allCuts, false);
        if (key !== null && taken.has(key)) continue;
        excluded.push(group);
        for (const row of own.of(group)) members.push(row);
      }
      members.sort((a, b) => a - b);
      outside = members;
      totals.addRest(excluded);
      return totals.rest;
    },
  };
}

/**
 * Applies a shape to a result. It does not change it: what it delivers is new.
 */
export function shapeResult(
  input: Pick<QueryResult, "columns" | "rows" | "truncated">,
  request: ShapeRequest,
  context: ShapeContext,
  compared?: ShapeComparedPeriod,
  /** These rows are of the other period of a comparison: where the days of its date go. */
  placed?: PlacedDates,
): ShapedResult {
  return shapeOf(input, rowCells(input.rows), request, context, compared, placed);
}

/**
 * The same as `shapeResult`, over the table by columns with which the rows travel to the shape
 * thread (`packRows`, ADR 0189). It gives exactly the same as over the rows it came from.
 */
export function shapePacked(
  packed: PackedRows,
  request: ShapeRequest,
  context: ShapeContext,
): ShapedResult {
  return shapeOf(packed, packedCells(packed), request, context);
}

function shapeOf(
  input: Pick<QueryResult, "columns" | "truncated">,
  read: PackedCells,
  request: ShapeRequest,
  context: ShapeContext,
  compared?: ShapeComparedPeriod,
  placed?: PlacedDates,
): ShapedResult {
  const { shape } = request;
  const calculated = shape?.calculated ?? [];
  const groupBy = shape?.groupBy ?? [];
  const measures = shape?.measures ?? [];
  const aggregated = shape?.groupBy !== undefined || shape?.measures !== undefined;
  const sort = (shape?.sort ?? []).map((s) => ({
    field: resolveField(s.field, context),
    direction: s.direction,
  }));
  const slots: Record<string, string[]> = Object.fromEntries(
    Object.entries(request.slots).map(([slot, refs]) => [
      slot,
      refs.map((ref) => resolveField(ref, context)),
    ]),
  );
  if (shape?.limit?.rest === true && !aggregated) throw shapeError("rest_needs_measures");
  const { given } = request;
  if (
    input.truncated &&
    given?.prefix !== true &&
    (aggregated ||
      sort.length > 0 ||
      shape?.limit !== undefined ||
      calculated.some((c) => c.op === "share"))
  ) {
    throw shapeError("truncated_input");
  }

  const collator = collatorOf(context.locale);
  const raw = sourceOf(input.columns, read);
  const kept = filterRows(raw, shape, context, collator);

  // The output columns from before the calculated ones, and one row per group or per row.
  const { source, keys } = groupingOf(raw, groupBy, context, placed);
  const numbers = numberReader(source);
  const aggregates = measures.map((m) => aggregateOf(m, source, numbers, collator));
  const columns: Column[] = aggregated
    ? [
        ...keys.map(
          (k): Column => ({ name: k.name, type: k.type, role: "dimension", masked: k.masked }),
        ),
        ...aggregates.map((a) => a.column),
      ]
    : source.columns.map(
        (c): Column => ({ name: c.name, type: c.type, role: null, masked: c.masked === true }),
      );

  const position = new Map<string, number | null>();
  const declare = (name: string, at: number) => {
    position.set(name, position.has(name) ? null : at);
  };
  columns.forEach((c, at) => {
    declare(c.name, at);
  });
  if (aggregated) {
    for (const [name, at] of position) {
      if (at === null) throw shapeError("duplicate_field", { field: name });
    }
  }
  const find = (name: string): { at: number; column: Column } => {
    const at = position.get(name);
    if (at === null) throw shapeError("ambiguous_field", { field: name });
    const column = at === undefined ? undefined : columns[at];
    if (at === undefined || column === undefined) {
      throw shapeError("unknown_field", { field: name });
    }
    return { at, column };
  };

  // The working table: one row per group, or per row that passed the filter, and one more at the
  // end for the rest one. The grouping columns and those of the result are read from their source
  // row; the measures and the calculated ones are kept in their column.
  const groups: Groups | null = !aggregated
    ? null
    : keys.length === 0
      ? oneGroup(kept)
      : groupRows(source, keys, kept);
  const count = groups === null ? kept.length : groups.count;
  // The rest row is not in the columns: each column has it apart, in `restCells`, so a column can
  // be released without losing the cell the rest still needs.
  const restAt = count;
  const restCells: Cell[] = [];
  const fromSource = (index: number, origin: ArrayLike<number>): WorkColumn =>
    new SourceColumn(source, index, origin, count);
  const stored = aggregates.map(() => new StoredColumn(count));
  // Without grouping, the columns of the working table start with all the source ones, each read from
  // its row (`kept`). No working column is built for each one: the review of a page calls the engine
  // thousands of times over many columns and almost no rows, and that building per call made it
  // slower than the previous engine (`page-review-pool.test.ts`, ADR 0189). `cells` keeps the others,
  // from position `fromRows`.
  const fromRows = groups === null ? source.columns.length : 0;
  const cells: WorkColumn[] =
    groups === null ? [] : [...keys.map((k) => fromSource(k.index, groups.first)), ...stored];
  const workColumn = (at: number): WorkColumn | undefined =>
    at < fromRows ? undefined : cells[at - fromRows];
  /** The value of a cell of the working table; row `restAt` is the rest one. */
  const cellOf = (row: number, at: number): Cell => {
    if (row === restAt) return restCells[at] ?? null;
    if (at >= fromRows) return workColumn(at)?.get(row) ?? null;
    const origin = row < count ? (kept[row] ?? -1) : -1;
    return origin < 0 ? null : source.cell(origin, at);
  };
  const setCell = (row: number, at: number, column: StoredColumn | undefined, value: Cell) => {
    if (row === restAt) restCells[at] = value;
    else column?.set(row, value);
  };
  /** The measures of a working row, from its rows of the source result. */
  const measureInto = (row: number, members: RowSet) => {
    aggregates.forEach((a, j) => {
      setCell(row, keys.length + j, stored[j], a.of(members));
    });
  };
  if (groups !== null) {
    for (let group = 0; group < groups.count; group += 1) measureInto(group, groups.of(group));
  }

  // With a minimum: the groups that do not come out, and those that come out with some figure null.
  const { minimum } = request;
  if (minimum !== undefined && groups === null) {
    throw new AppError("internal", "A shape without groups has no minimum to apply");
  }
  const withheld = new Set<number>();
  /** Working row → the positions of its figures that are null. */
  const incomplete = new Map<number, readonly number[]>();
  if (minimum !== undefined) {
    /** Zero hides nothing: there is no value behind it. */
    const tooFew = (group: number, name: string) => {
      const behind = Number(cellOf(group, find(name).at) ?? 0);
      return behind !== 0 && !(behind >= minimum.rows);
    };
    const counted = Object.entries(minimum.valueRows);
    for (let group = 0; group < count; group += 1) {
      const lone = counted.filter(([, name]) => tooFew(group, name));
      if (tooFew(group, minimum.groupRows) || (minimum.whole && lone.length > 0)) {
        withheld.add(group);
        continue;
      }
      if (lone.length === 0) continue;
      const places = lone.map(([measure]) => find(measure).at);
      for (const at of places) setCell(group, at, stored[at - keys.length], null);
      incomplete.set(group, places);
    }
  }
  const withheldGroups = withheld.size + (given?.withheld?.groups ?? 0);

  // Each calculated one: its input columns, already checked, in the order they are declared.
  const late = orderDependentFields(shape);
  // The formulas are checked against the dataset columns: those of these rows, unless the source has
  // already summarized.
  const prepared = formulasOf(
    given?.formulas === undefined ? shape : { ...shape, measures: [...given.formulas.measures] },
    given?.formulas?.columns ?? source.columns,
    new Map(aggregates.map((a) => [a.column.name, a.column])),
    context,
    compared !== undefined,
  );
  // That of the other period is counted over its rows, which only arrive with all those of this
  // one.
  const looksBack = prepared?.plan.groupings.some((one) => one.compared) === true;
  if (looksBack && (compared === undefined || given !== undefined || groups === null)) {
    throw new AppError("internal", "The shape compares a period that did not come");
  }
  // A formula can summarize a group chosen by a condition: no count says from how many rows it comes.
  if (minimum !== undefined && prepared !== null) {
    throw new AppError("internal", "A shape with formulas has no minimum to apply");
  }
  const formulaOf = (name: string): FormulaField | undefined => prepared?.fields.get(name);
  interface Calculation {
    readonly spec: PageCalculated;
    readonly at: number;
    readonly column: Column;
    readonly values: StoredColumn;
    readonly inputs: readonly { at: number; column: Column }[];
  }
  function declareCalculation(
    spec: PageCalculated,
    column: Column,
    inputs: Calculation["inputs"],
  ): Calculation {
    const at = columns.length;
    columns.push(column);
    const values = new StoredColumn(count);
    cells.push(values);
    declare(spec.name, at);
    return { spec, at, column, values, inputs };
  }
  const calculations: Calculation[] = calculated.map((spec) => {
    if (spec.op === "formula") {
      const formula = formulaOf(spec.name);
      if (position.has(spec.name)) throw shapeError("duplicate_field", { field: spec.name });
      if (formula === undefined) throw new Error("The shape engine lost a formula");
      const { name, type, masked } = formula;
      return declareCalculation(
        spec,
        { name, type, role: "measure", masked },
        [...new Set(formula.inputs)].map(find),
      );
    }
    const names = spec.op === "ratio" ? [spec.numerator, spec.denominator] : [spec.field];
    const inputs = names.map((name) => {
      const found = find(name);
      if (found.column.role === "dimension") throw shapeError("unknown_field", { field: name });
      if (!isNumeric(found.column.type)) throw shapeError("wrong_type", { field: name });
      return found;
    });
    if (position.has(spec.name)) throw shapeError("duplicate_field", { field: spec.name });
    const column: Column = {
      name: spec.name,
      type: spec.op === "cumulative" ? (inputs[0]?.column.type ?? "float") : "float",
      role: "measure",
      masked: inputs.some((i) => i.column.masked),
    };
    return declareCalculation(spec, column, inputs);
  });

  const all = Array.from({ length: count }, (_, row) => row);
  const rows = withheld.size === 0 ? all : all.filter((row) => !withheld.has(row));
  // The totals the formulas ask for. They are only counted here, and only once.
  let leaves:
    | (FormulaTotals & {
        addRest?: (groups: readonly number[], staying: readonly number[]) => void;
      })
    | undefined;
  /** The values of the cuts of a group of the response. */
  const cutsOf = (group: number): CommonValue[] =>
    keys.map((k) => source.cell(groups?.first[group] ?? -1, k.index));
  const formulaTotals = (fields: FormulaFields) => {
    if (leaves !== undefined) return leaves;
    leaves = ownTotals(fields);
    if (!looksBack || compared === undefined) return leaves;
    // `COMPARED` and `CHANGE` read their groupings from the other period; the others, from this
    // one.
    const here = leaves;
    const there = comparedTotals(compared, fields, shape, context, collator);
    const isThere = fields.plan.groupings.map((one) => one.compared);
    const both =
      (mine: FormulaSummaryReader, theirs: () => FormulaSummaryReader): FormulaSummaryReader =>
      (at, summary) =>
        isThere[at] === true ? theirs()(at, summary) : mine(at, summary);
    let rest: FormulaSummaryReader | null = null;
    leaves = {
      group: (group) => {
        let pair: FormulaSummaryReader | undefined;
        return both(here.group(group), () => {
          pair ??= there.group(cutsOf(group));
          return pair;
        });
      },
      all: both(here.all, () => there.all),
      rest: both(here.rest, () => {
        if (rest === null) throw new Error("The shape engine read the rest before making it");
        return rest;
      }),
      counted: here.counted,
      addRest: (excluded, staying) => {
        here.addRest?.(excluded, staying);
        rest = there.rest(staying.map(cutsOf));
      },
    };
    return leaves;
  };
  const ownTotals = (fields: FormulaFields): NonNullable<typeof leaves> => {
    const own = groups ?? oneGroup(kept);
    const typeOf = (name: string) => find(name).column.type;
    if (given?.formulas !== undefined) {
      return givenTotals(
        fields,
        given.formulas,
        (group, at) => source.cell(own.first[group] ?? -1, at),
        typeOf,
      );
    }
    const aggregate = (name: string) => aggregates[find(name).at - keys.length];
    return totalsOf({
      prepared: fields,
      rows: kept,
      own,
      groupBy: (cuts) =>
        cuts.length === 0
          ? oneGroup(kept)
          : groupRows(
              source,
              cuts.flatMap((at) => keys[at] ?? []),
              kept,
            ),
      column: (name) => {
        const { index, type } = source.column(name);
        return (row) => readValue(source.cell(row, index), type);
      },
      measure: (name, members) => readValue(aggregate(name)?.of(members) ?? null, typeOf(name)),
      ownMeasure: (name, group) =>
        readValue(cellOf(group === "rest" ? restAt : group, find(name).at), typeOf(name)),
    });
  };
  /** The rows where a formula lacked a part. */
  const halfRead = new Map<string, Set<number>>();
  const fillFormula = (
    calculation: Calculation,
    field: FormulaField,
    target: readonly number[],
  ) => {
    if (prepared === null || field.masked || field.unavailable !== undefined) return;
    const { at, values, column } = calculation;
    const missing = halfRead.get(field.name) ?? new Set<number>();
    halfRead.set(field.name, missing);
    if (groups === null) {
      const read = (name: string) => {
        const { at: from, column: of } = find(name);
        return (row: number): FormulaValue => readValue(cellOf(row, from), of.type);
      };
      const value = rowCalculation(prepared, field.formula, read);
      const flag = field.flag === null ? null : rowCalculation(prepared, field.flag, read);
      for (const row of target) {
        setCell(row, at, values, cellOfFormula(value(row), column.type));
        if (flag?.(row) === true) missing.add(row);
      }
      return;
    }
    const totals = formulaTotals(prepared);
    const next = startField(prepared, field);
    for (const row of target) {
      const cell = next(row === restAt ? totals.rest : totals.group(row));
      setCell(row, at, values, cellOfFormula(cell.value, column.type));
      if (cell.missing) missing.add(row);
    }
  };

  /**
   * The total of a field: what it is worth over all the rows that passed the filter. It is not the
   * sum of the output rows: the total of an average is the average of everything.
   */
  const totals = new Map<string, { type: CommonType; value: Cell }>();
  const totalOf = (name: string): { type: CommonType; value: Cell } => {
    let total = totals.get(name);
    if (total !== undefined) return total;
    const calculation = calculations.find((c) => c.spec.name === name);
    const formula = formulaOf(name);
    if (
      (calculation === undefined || (formula !== undefined && groups === null)) &&
      given?.totals &&
      Object.hasOwn(given.totals, name)
    ) {
      const { column } = find(name);
      total = { type: column.type, value: column.masked ? null : (given.totals[name] ?? null) };
    } else if (calculation === undefined) {
      const { at, column } = find(name);
      const aggregate = aggregates[at - keys.length];
      total = {
        type: column.type,
        value: column.masked
          ? null
          : aggregated
            ? (aggregate?.of(kept) ?? null)
            : sumOf(source, numbers, at, column.type, kept),
      };
    } else if (formula !== undefined && prepared !== null) {
      const { at, column } = calculation;
      total = {
        type: column.type,
        value:
          formula.masked || formula.unavailable !== undefined
            ? null
            : groups === null
              ? sumCells(column.type, rows, (row) => cellOf(row, at))
              : cellOfFormula(
                  startField(prepared, formula)(formulaTotals(prepared).all).value,
                  column.type,
                ),
      };
    } else {
      const { spec, column } = calculation;
      if (spec.op === "formula") throw new Error("The shape engine lost a formula");
      if (spec.op === "cumulative") {
        total = totalOf(spec.field);
      } else if (spec.op === "share") {
        const base = totalOf(spec.field);
        const number = numberOf(base.type, base.value);
        total = { type: column.type, value: divide(number, number) };
      } else {
        const a = totalOf(spec.numerator);
        const b = totalOf(spec.denominator);
        total = {
          type: column.type,
          value: divide(numberOf(a.type, a.value), numberOf(b.type, b.value)),
        };
      }
    }
    totals.set(name, total);
    return total;
  };

  /** Fills the column of a calculated one in those working rows. */
  const fill = (calculation: Calculation, target: readonly number[]) => {
    const { spec, at, values, inputs } = calculation;
    const formula = formulaOf(spec.name);
    if (formula !== undefined) {
      fillFormula(calculation, formula, target);
      return;
    }
    const [first, second] = inputs;
    if (first === undefined) return;
    const read = (row: number, from: { at: number; column: Column }) =>
      numberOf(from.column.type, cellOf(row, from.at));
    if (spec.op === "cumulative") {
      const running = runningSum(
        first.column.type,
        target.map((row) => cellOf(row, first.at)),
      );
      target.forEach((row, i) => {
        setCell(row, at, values, running[i] ?? null);
      });
      return;
    }
    if (spec.op === "share") {
      const total = totalOf(spec.field);
      const whole = numberOf(total.type, total.value);
      for (const row of target) setCell(row, at, values, divide(read(row, first), whole));
      return;
    }
    if (second === undefined) return;
    for (const row of target) {
      setCell(row, at, values, divide(read(row, first), read(row, second)));
    }
  };
  // The columns that travel (they are checked at the end, in step 7).
  const against = request.compare?.against;
  const wanted = new Set<string>([
    ...Object.values(slots).flat(),
    ...(against?.kind === "measure" && against.field !== undefined ? [against.field] : []),
    ...(request.keep ?? []),
  ]);
  // What is read of a column after filling the calculated ones from before the order: the order,
  // what travels and the running totals. It is looked up without failing: a name that is not there
  // fails later, in its usual place.
  const atOf = (name: string): number | undefined => position.get(name) ?? undefined;
  const readLater = new Set<number | undefined>([
    ...sort.map(({ field }) => atOf(field)),
    ...[...wanted].map(atOf),
    ...calculations
      .filter((c) => late.has(c.spec.name))
      .flatMap((c) => [c.at, ...c.inputs.map((input) => input.at)]),
    // The warning of a formula per row says which columns came empty.
    ...(groups === null ? [...(prepared?.fields.values() ?? [])] : []).flatMap((one) =>
      one.flag === null ? [] : one.inputs.map(atOf),
    ),
  ]);
  /** The last calculated one from before the order that reads each column. */
  const lastReader = new Map<number, Calculation>();
  for (const c of calculations) {
    if (late.has(c.spec.name)) continue;
    for (const input of c.inputs) lastReader.set(input.at, c);
  }
  /** Releases a stored column that nobody else is going to read. */
  const release = (at: number) => {
    const column = workColumn(at);
    if (column instanceof StoredColumn && !readLater.has(at)) column.drop();
  };
  // The measures no calculated one reads, as soon as all are there; each other column, after its
  // last reader. Everything is calculated the same, in the same order: only what is no longer read
  // is released.
  stored.forEach((_, j) => {
    if (!lastReader.has(keys.length + j)) release(keys.length + j);
  });
  for (const c of calculations) {
    if (late.has(c.spec.name)) continue;
    fill(c, rows);
    for (const input of c.inputs) if (lastReader.get(input.at) === c) release(input.at);
    if (!lastReader.has(c.at)) release(c.at);
  }

  // ── 4. Order ──
  const sorters = sort.map(({ field, direction }) => {
    if (late.has(field)) throw shapeError("sort_by_cumulative", { field });
    const { at, column } = find(field);
    const ordering = orderingOf(column.type, collator);
    if (ordering === null) throw shapeError("wrong_type", { field });
    return { at, ordering, sign: direction === "asc" ? 1 : -1 };
  });
  let order: number[] = [...rows];
  // With a minimum (ADR 0271), without a requested order the groups go by their keys, from smallest
  // to largest. As they came, they would follow the order of the dataset query, and if that query
  // orders by a value, they would let one see where a figure that is not delivered falls (ADR 0282).
  if (sorters.length > 0 || minimum !== undefined) {
    // With groups, a tie is broken by the grouping columns, from smallest to largest: that way the
    // first N do not depend on the order the source delivered the rows in.
    if (aggregated) {
      keys.forEach((k, at) => {
        const ordering: Ordering = orderingOf(k.type, collator) ?? {
          prepare: (value) => valueKey(k.type, value) ?? "",
          compare: (a, b) => compareText(String(a), String(b)),
        };
        sorters.push({ at, ordering, sign: 1 });
      });
    }
    const prepared = sorters.map(({ at, ordering }) =>
      all.map((row) => {
        const value = cellOf(row, at);
        return value === null ? null : ordering.prepare(value);
      }),
    );
    // What is still tied stays as it came: `sort` is stable.
    order.sort((x, y) => {
      for (let i = 0; i < sorters.length; i += 1) {
        const sorter = sorters[i];
        const a = prepared[i]?.[x] ?? null;
        const b = prepared[i]?.[y] ?? null;
        if (sorter === undefined || (a === null && b === null)) continue;
        // Null goes at the end in both directions.
        if (a === null) return 1;
        if (b === null) return -1;
        const compared = sorter.ordering.compare(a, b);
        if (compared !== 0) return compared * sorter.sign;
      }
      return 0;
    });
  }

  // ── 5. Limit and rest ──
  const rowsBeforeLimit = given?.rowsBeforeLimit ?? order.length;
  const limit = shape?.limit;
  let excluded: number[] = [];
  if (limit !== undefined && order.length > limit.count) {
    excluded = order.slice(limit.count);
    order = order.slice(0, limit.count);
  }
  const output: number[] = order;
  let restRow: number | null = null;
  // Without measures or formulas, a rest row would say nothing.
  const restGiven = given?.rest;
  if (
    limit?.rest === true &&
    withheldGroups === 0 &&
    (excluded.length > 0 || restGiven !== undefined) &&
    (aggregates.length > 0 || prepared !== null) &&
    groups !== null
  ) {
    // Its grouping columns go null: the rest row has no source row.
    if (restGiven === undefined) {
      const members: number[] = [];
      for (const i of excluded) for (const at of groups.of(i)) members.push(at);
      members.sort((a, b) => a - b);
      measureInto(restAt, members);
      if (prepared !== null) formulaTotals(prepared).addRest?.(excluded, output);
    } else {
      aggregates.forEach((a, j) => {
        restCells[keys.length + j] = a.column.masked ? null : (restGiven[a.column.name] ?? null);
      });
    }
    const missing = new Set([
      ...[...incomplete.values()].flat(),
      ...(given?.withheld?.measures ?? []).map((name) => find(name).at),
    ]);
    for (const at of missing) restCells[at] = null;
    if (missing.size > 0) incomplete.set(restAt, [...missing]);
    for (const c of calculations) if (!late.has(c.spec.name)) fill(c, [restAt]);
    restRow = output.length;
    output.push(restAt);
  }

  // ── 6. Running totals ──
  for (const c of calculations) if (late.has(c.spec.name)) fill(c, output);

  // ── 7. What travels ──
  const chosen = [...wanted].map((name) => find(name)).sort((a, b) => a.at - b.at);
  const notices = chosen.flatMap(({ column }): ShapeNotice[] => {
    const formula = formulaOf(column.name);
    if (formula === undefined || prepared === null || formula.masked) return [];
    const { name: field, emptyVariables } = formula;
    if (formula.unavailable !== undefined) return [{ code: formula.unavailable, field }];
    const missing = output.filter((row) => halfRead.get(field)?.has(row));
    const found = emptyVariables.map(
      (variable): ShapeNotice => ({ code: "empty_variable", field, variable }),
    );
    if (missing.length === 0 && groups === null) return found;
    if (groups === null) {
      const empty = formula.inputs.filter((name) => {
        const { at } = find(name);
        return missing.some((row) => cellOf(row, at) === null);
      });
      const count = missing.length;
      return [...found, { code: "empty_operands", field, of: "rows", count, columns: empty }];
    }
    // Between totals the groups are counted; per row, the rows of the delivered groups.
    if (missing.length > 0) {
      found.push({ code: "empty_operands", field, of: "groups", count: missing.length });
    }
    let count = 0;
    const empty: string[] = [];
    prepared.counts.forEach((one, i) => {
      if (one.field !== field) return;
      const { counted } = formulaTotals(prepared);
      const sum = output.reduce((so, row) => so + counted(i, row === restAt ? "rest" : row), 0);
      if (one.column === null) count += sum;
      else if (sum > 0 && !empty.includes(one.column)) empty.push(one.column);
    });
    if (count > 0) found.push({ code: "empty_operands", field, of: "rows", count, columns: empty });
    return found;
  });
  return {
    columns: chosen.map(({ column }): ShapedColumn => {
      const magnitude = formulaOf(column.name)?.magnitude ?? null;
      return {
        name: column.name,
        type: column.type,
        role: column.role,
        ...(column.masked ? { masked: true as const } : {}),
        ...(magnitude === null ? {} : { magnitude }),
      };
    }),
    rows: output.map((row) => chosen.map(({ at }) => cellOf(row, at))),
    slots,
    restRow,
    rowsBeforeLimit,
    ...(minimum === undefined
      ? {}
      : {
          withheld: {
            groups: withheldGroups,
            values: output
              .flatMap((row) => incomplete.get(row) ?? [])
              .filter((at) => chosen.some((one) => one.at === at)).length,
          },
        }),
    truncated: input.truncated,
    ...(notices.length === 0 ? {} : { notices }),
  };
}
