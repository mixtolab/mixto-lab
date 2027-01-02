/**
 * A fact table facing a question (ADR 0225, rule 3.1: each one is aggregated alone): how it is cut
 * and filtered, which measures can be given and which rows belong to whoever asks.
 */
import { type CommonType, isCommonValue, toCommonValue } from "@mixto/connectors";
import { type FormulaSqlOptions, formulaSql, formulaSummarySql } from "@mixto/connectors/formula";
import {
  AppError,
  type DatasetColumn,
  type DatasetColumnFormat,
  type RowFilter,
} from "@mixto/core";
import {
  type DataModel,
  type DataModelAggregateMeasure,
  type DataModelDateKind,
  type DataModelErrorCode,
  type DataModelQuestion,
  dataModelPaths,
  isFormulaMeasure,
} from "@mixto/core/data-model";
import {
  checkFormula,
  emptyOperands,
  type FormulaCallNode,
  type FormulaKind,
  type FormulaMagnitude,
  type FormulaNode,
  namesIn,
} from "@mixto/core/formula";
import { isCalendarDate } from "../dates";
import type { SourceMeasure } from "../pushdown";
import { shapeError } from "../shape";
import { type ComparedLevel, type ComparedPeriod, dropsUnpaired, keepsGrain } from "./compared";
import type { Engine } from "./engine-context";
import { modelError, questionError } from "./errors";
import { ownClass, type Prepared, type PreparedTable } from "./prepare";
import { allSimplePaths, modelSteps } from "./routes";
import { type DateRef, type Path, pathKey, type Spot } from "./source";
import { calendarLevels, canCut, isPeriodLevel, type PeriodLevel, periodStart } from "./time";

export type Filter = DataModelQuestion["filters"][number];

/** The date of a fact table for this question: its own, or the other one asked for. */
export interface FactDate {
  readonly column: string;
  readonly kind: DataModelDateKind;
  readonly grain: string;
}

/** Where a cut comes from (or what a filter compares). */
export type Target =
  | {
      readonly kind: "column";
      readonly path: Path;
      readonly column: string;
      readonly dateKind: DataModelDateKind | null;
    }
  | {
      readonly kind: "bucket";
      readonly path: Path;
      readonly column: string;
      readonly dateKind: DataModelDateKind;
      readonly level: PeriodLevel;
    }
  | { readonly kind: "calendar"; readonly date: DateRef; readonly column: string };

export interface Cut {
  readonly name: string;
  /** `null`: the column arrives empty for whoever asks, and it is not grouped by. */
  readonly target: Target | null;
  readonly type: CommonType;
  /** Comes from the date of the row: in a snapshot, it is the date of the snapshot. */
  readonly ofTime: boolean;
}

export interface Condition {
  readonly filter: Filter;
  readonly target: Target;
  readonly ofTime: boolean;
  /** In the other period, it looks at the day the row is compared with and not its own. */
  readonly placed: boolean;
}

export interface Unavailable {
  readonly reason: DataModelErrorCode;
  readonly name: string | null;
  /** With `grain_not_available`, when a filter splits one of its periods: what each of them is. */
  readonly grain?: PeriodLevel | undefined;
}

export interface FactPlan {
  readonly table: PreparedTable;
  readonly date: FactDate | null;
  readonly cuts: readonly Cut[];
  readonly conditions: readonly Condition[];
  /** Its rows are those of the period compared with. `null`: those of the question. */
  readonly compared: ComparedPeriod | null;
  /** The sets its rows have to be in, besides the conditions: these also go in there. */
  readonly sets: readonly string[];
  /** If something of the question does not reach the table: none of its measures is delivered. */
  readonly unavailable: Unavailable | null;
}

/** Up to where a cut by the date of the row is joined: its period, or the day. */
export const levelOf = (target: Target): ComparedLevel =>
  target.kind === "bucket" ? target.level : null;

/** One snapshot per day: its date is a day, although its column is a moment. */
const isDaily = ({ definition }: PreparedTable): boolean =>
  definition.kind === "snapshot" &&
  (definition.date.grain !== "hour" || definition.gaps === "carry");

/** Whether in the other period the days that are not compared with any are left out. */
export function pairedOnly({ compared, cuts, conditions }: FactPlan): boolean {
  if (compared === null) return false;
  return (
    compared.onlyPaired ||
    conditions.some((one) => one.placed) ||
    cuts.some(({ ofTime, target }) => ofTime && target !== null && dropsUnpaired(levelOf(target)))
  );
}

// ── The date of the table ───────────────────────────────────────────────────────────────

export function factDate(engine: Engine, fact: string): FactDate | null {
  const { definition } = engine.table(fact);
  if (definition.kind === "rows") {
    for (const name of engine.prepared.question.relations) {
      const other = Object.hasOwn(definition.otherDates ?? {}, name)
        ? definition.otherDates?.[name]
        : undefined;
      if (other !== undefined) return other;
    }
  }
  return definition.date ?? null;
}

/** The first and last date of the period of `grain` are edges: a filter cannot split it. */
function alignedWithGrain(engine: Engine, grain: string, filter: Filter): boolean {
  if (grain === "day" || grain === "hour" || !("value" in filter)) return true;
  // A level of one's own has no length that can be calculated without looking at the calendar.
  const time = engine.prepared.model.time;
  if (!isPeriodLevel(grain) || time === undefined) return false;
  const start = (value: unknown) =>
    isCalendarDate(value) && periodStart(value, grain, time) === value;
  const end = (value: unknown) => {
    if (!isCalendarDate(value)) return false;
    if (value === "9999-12-31") return true;
    const next = new Date(`${value}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    return start(next.toISOString().slice(0, 10));
  };
  const list = Array.isArray(filter.value) ? filter.value : [filter.value];
  switch (filter.op) {
    case "gte":
    case "lt":
      return start(filter.value);
    case "lte":
    case "gt":
      return end(filter.value);
    case "between":
      return start(list[0]) && end(list[1]);
    case "eq":
    case "in":
      // Equal to a day is asking for a day: only if the period is of one day, and it is not.
      return false;
    case "ne":
    case "not_in":
      return false;
    default:
      return true;
  }
}

// ── Cuts and filters ───────────────────────────────────────────────────────────────────

const RANGES: ReadonlySet<string> = new Set(["gt", "gte", "lt", "lte", "between"]);

/** The values of a filter have to be of the type of its column. */
function checkValues(filter: Filter, type: CommonType, name: string): void {
  if (!("value" in filter)) return;
  const bad = () => {
    throw shapeError("invalid_value", { field: name });
  };
  if (type === "json" || type === "binary") bad();
  if (type === "text" && RANGES.has(filter.op)) {
    throw questionError("filter_not_supported", { field: name, op: filter.op });
  }
  for (const value of Array.isArray(filter.value) ? filter.value : [filter.value]) {
    const fits = (() => {
      switch (type) {
        case "integer":
        case "decimal":
          if (typeof value === "number") return Number.isFinite(value);
          return typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value);
        case "float":
          return typeof value === "number" && Number.isFinite(value);
        case "datetime":
          return isCalendarDate(value) || isCommonValue("datetime", value);
        case "date":
          return isCalendarDate(value);
        default:
          return isCommonValue(type, value);
      }
    })();
    if (!fits) bad();
    if (type === "integer" || type === "decimal") toCommonValue("decimal", String(value));
  }
}

/** Whether a filter over a date compares days, and not moments. */
const ofDays = (filter: Filter): boolean =>
  !("value" in filter) ||
  (Array.isArray(filter.value) ? filter.value : [filter.value]).every(isCalendarDate);

class Refused extends Error {
  constructor(readonly unavailable: Unavailable) {
    super(unavailable.reason);
  }
}
/** Whoever asks cannot see one of the columns. */
class Restricted extends Error {}

/**
 * Whether from a table with a piece of data every `grain` that column of the calendar can be read. The
 * calendar does not say of what detail each column is: a level does.
 */
function calendarFits(model: DataModel, grain: string, column: string): boolean {
  const level = model.time?.calendar?.levels.find((one) => one.column === column)?.name;
  return level === undefined ? grain === "day" || grain === "hour" : canCut(model, grain, level);
}

/**
 * How a fact table reaches each cut and filter of the question. `kept`: only those cuts, by their
 * position (those a `TOTAL` keeps). `compared`: in that period, the one the question is compared with.
 * `sets`: only the rows of those.
 */
export function planFact(
  engine: Engine,
  fact: string,
  kept: readonly number[],
  compared: ComparedPeriod | null,
  sets: readonly string[] = [],
): FactPlan {
  const { prepared } = engine;
  const { model, question } = prepared;
  const table = engine.table(fact);
  const date = factDate(engine, fact);
  const calendar = model.time?.calendar;
  const levels = calendarLevels(model);
  const refuse = (reason: DataModelErrorCode, name: string | null, grain?: PeriodLevel): never => {
    throw new Refused({ reason, name, grain });
  };

  /** The path to a table, with its relationships sound. */
  const reach = (to: string, name: string): Path => {
    const found = prepared.route(fact, to);
    if (found.kind === "none") return refuse("grain_not_available", name);
    if (found.kind === "ambiguous") {
      throw modelError("ambiguous_path", {
        from: fact,
        to,
        paths: found.paths.map((steps) => steps.map((step) => step.relation)),
      });
    }
    for (const step of found.steps) {
      if (prepared.brokenRelations.has(step.relation)) {
        throw modelError("unknown_name", { name: step.relation });
      }
    }
    return found.steps;
  };

  const own = (name: string): FactDate => date ?? refuse("grain_not_available", name);

  /** The class of the column for whoever asks: a hidden one does not exist. */
  const classOf = (at: string, column: string, name: string) => {
    const found = prepared.classOf(at, column);
    if (found === "hidden") throw modelError("unknown_name", { name });
    return found === "sensitive" ? "masked" : "normal";
  };

  type Found = { target: Target; behind: [string, string][]; type: CommonType; ofTime: boolean };

  /**
   * Whether whoever asks cannot see any of the columns behind it. What the calendar says of a day says
   * something of the date it is reached by, so that date also counts.
   */
  const masked = (behind: Found["behind"], name: string): boolean =>
    behind.map(([at, column]) => classOf(at, column, name)).includes("masked");

  /** Which column is behind a dimension name, with its path. */
  const resolve = (name: string, level: string | undefined): Found => {
    const common = model.time?.dimension === name;
    const dimension = Object.hasOwn(model.dimensions, name) ? model.dimensions[name] : undefined;
    if (!common && (dimension === undefined || prepared.brokenDimensions.has(name))) {
      throw modelError("unknown_name", { name });
    }

    if (calendar !== undefined && dimension?.table === calendar.table) {
      const when = own(name);
      if (!calendarFits(model, when.grain, dimension.column)) refuse("grain_not_available", name);
      if (prepared.brokenCalendar) throw modelError("unknown_name", { name });
      const type = engine.columnType(calendar.table, dimension.column);
      const target: Target = {
        kind: "calendar",
        date: { path: [], column: when.column, kind: when.kind },
        column: dimension.column,
      };
      const behind: Found["behind"] = [
        [calendar.table, dimension.column],
        [fact, when.column],
      ];
      return { target, behind, type, ofTime: true };
    }

    const path = common || dimension === undefined ? [] : reach(dimension.table, name);
    const at = common || dimension === undefined ? fact : dimension.table;
    const column = common || dimension === undefined ? own(name).column : dimension.column;
    const ofTime = path.length === 0 && date !== null && column === date.column;
    const dateKind = ofTime ? date.kind : (dimension?.date ?? null);
    if (level !== undefined && dateKind !== null) {
      if (ofTime && !canCut(model, date.grain, level)) refuse("grain_not_available", name);
      if (levels.includes(level)) {
        const spec = calendar?.levels.find((one) => one.name === level);
        if (calendar === undefined || spec === undefined || prepared.brokenCalendar) {
          throw modelError("unknown_name", { name: level });
        }
        const target: Target = {
          kind: "calendar",
          date: { path, column, kind: dateKind },
          column: spec.column,
        };
        const type = engine.columnType(calendar.table, spec.column);
        const behind: Found["behind"] = [
          [at, column],
          [calendar.table, spec.column],
        ];
        return { target, behind, type, ofTime };
      }
      if (!isPeriodLevel(level)) return refuse("grain_not_available", name);
      const target: Target = { kind: "bucket", path, column, dateKind, level };
      return { target, behind: [[at, column]], type: "date", ofTime };
    }
    const target: Target = { kind: "column", path, column, dateKind };
    return { target, behind: [[at, column]], type: engine.columnType(at, column), ofTime };
  };

  let unavailable: Unavailable | null = null;
  const cuts: Cut[] = [];
  const conditions: Condition[] = [];
  for (const { dimension: name, level } of kept.flatMap((at) => question.by[at] ?? [])) {
    try {
      const found = resolve(name, level);
      // A loose moment has nothing to be compared with: only its day.
      if (compared !== null && found.ofTime && found.type === "datetime" && !isDaily(table)) {
        refuse("grain_not_available", name);
      }
      const target = masked(found.behind, name) ? null : found.target;
      cuts.push({ name, target, type: found.type, ofTime: found.ofTime });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      unavailable ??= error.unavailable;
    }
  }
  const common = model.time?.dimension;
  const fetch = compared?.fetch ?? null;
  // The days asked of the other period go in place of those of the question.
  const filters: readonly Filter[] =
    fetch === null || common === undefined
      ? question.filters
      : [
          { field: common, op: "between", value: [fetch.from, fetch.to] },
          ...question.filters.filter((one) => one.field !== common),
        ];
  for (const filter of filters) {
    const name = filter.field;
    try {
      // A filter compares the column, not its period.
      const found = resolve(name, undefined);
      if (masked(found.behind, name)) throw shapeError("field_masked", { field: name });
      checkValues(filter, found.type, name);
      if (found.ofTime && date !== null) {
        if (found.target.kind === "column" && !alignedWithGrain(engine, date.grain, filter)) {
          // Of a level of its own it is not known which days are whole, and none can be asked for.
          const { grain } = date;
          refuse("grain_not_available", name, isPeriodLevel(grain) ? grain : undefined);
        }
        if (compared !== null && !keepsGrain(compared, date.grain, model.time ?? null)) {
          refuse("grain_not_available", name);
        }
      }
      const placed = compared !== null && found.ofTime && name !== common;
      if (placed && found.target.kind === "column" && !ofDays(filter)) {
        throw questionError("date_filter_not_comparable", { field: name });
      }
      conditions.push({ filter, target: found.target, ofTime: found.ofTime, placed });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      unavailable ??= error.unavailable;
    }
  }
  for (const name of sets) {
    const set = Object.hasOwn(model.sets ?? {}, name) ? model.sets?.[name] : undefined;
    const read = engine.sets.found.get(name);
    if (set === undefined || read === undefined) {
      unavailable ??= { reason: "set_not_available", name };
      continue;
    }
    if (read.kind === "unavailable") unavailable ??= { reason: read.reason, name };
    // What whoever asks does not see is said of each measure, not of the table.
    if (read.kind !== "values") continue;
    try {
      const found = resolve(set.dimension, undefined);
      const filter = { field: set.dimension, op: "in", value: [...read.values] } as Filter;
      // Its values are of the row itself: in the other period they are not moved.
      conditions.push({ filter, target: found.target, ofTime: found.ofTime, placed: false });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      unavailable ??= error.unavailable;
    }
  }
  return { table, date, cuts, conditions, compared, sets, unavailable };
}

// ── Measures ────────────────────────────────────────────────────────────────────────────

export type CurrencySource =
  | { readonly kind: "fixed"; readonly currency: string }
  | {
      readonly kind: "columns";
      readonly columns: readonly Spot[];
      readonly fallback: string | null;
    };

/** A column that is aggregated as is. */
export interface ColumnInput extends Spot {
  readonly kind: "column";
  readonly type: CommonType;
}

/** A column a formula names, from the table that is aggregated. */
export interface FormulaColumnAt extends Spot {
  /** Only of a `datetime`: how it was declared in the model. */
  readonly dateKind: DataModelDateKind | null;
}

/** What is aggregated is a formula per row (ADR 0251). */
export interface FormulaInput {
  readonly kind: "formula";
  readonly summary: FormulaCallNode;
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  readonly type: CommonType;
  readonly columns: readonly FormulaColumnAt[];
  /** The formula that says in which rows a part was missing, or `null` if never. */
  readonly missing: {
    readonly formula: FormulaNode;
    readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  } | null;
  /** The currency is below (kilos per dollar): on converting it is divided by the rate. */
  readonly inverse: boolean;
}

/** What the source summarizes: a measure that gathers a column, or a summary of a formula. */
export interface MeasurePlan {
  /** With which name its result comes back. */
  readonly name: string;
  readonly table: string;
  readonly agg: SourceMeasure["agg"];
  /** How it is joined over time, if it is of snapshots. */
  readonly overTime: DataModelAggregateMeasure["overTime"];
  /** `null` when counting rows. */
  readonly value: ColumnInput | FormulaInput | null;
  /**
   * Where the currency of each row comes from; `null` if it is not an amount with a currency. A count that
   * goes with an amount separated by currency also carries it, to be separated the same (`separate`).
   */
  readonly currency: CurrencySource | null;
  /** Each row has to be taken to the requested currency. */
  readonly converts: boolean;
  /** The shape of the figure, already with what its column says (ADR 0223). */
  readonly format: DataModelAggregateMeasure["format"];
  /** How it is written: it travels in the column of the response. */
  readonly shown: ColumnShape;
}

/** How a column of the response is written. */
export interface ColumnShape {
  readonly format?: DatasetColumnFormat;
  readonly decimals?: number;
}

export type MeasureOutcome =
  | { readonly kind: "ok"; readonly plan: MeasurePlan }
  | { readonly kind: "unavailable"; readonly unavailable: Unavailable }
  | { readonly kind: "restricted" };

type MeasureFormat = DataModelAggregateMeasure["format"];
/** Where a currency comes from, as the model says it. */
export type ModelCurrency = Extract<MeasureFormat, { kind: "currency" }>["currency"];

const MAGNITUDE_KEPT: ReadonlySet<string> = new Set(["sum", "avg", "min", "max"]);

/**
 * What the figure of a measure goes in (ADR 0223): what the model says and, if it does not say a
 * currency or unit, what the dataset column it aggregates says. Counting inherits nothing.
 * `conflict`: the two say and it is not the same, so there is no way to know what the numbers are
 * in and they are not delivered.
 */
function measureFormat(
  prepared: Prepared,
  measure: DataModelAggregateMeasure,
): { readonly format: MeasureFormat } | "conflict" {
  const { format, value } = measure;
  if (value.agg === "count_rows" || !MAGNITUDE_KEPT.has(value.agg)) return { format };
  const table = ("columnTable" in value ? value.columnTable : undefined) ?? measure.table;
  const column = prepared.tables.get(table)?.columns.get(value.column);
  const money = column?.format === "currency";
  const named = money ? (column.currency ?? null) : null;
  const unit = column?.format === "number" ? (column.unit ?? null) : null;

  if (format === undefined || (format.kind === "number" && format.unit === undefined)) {
    if (money) {
      const currency =
        named === null
          ? { kind: "workspace" as const }
          : { kind: "fixed" as const, currency: named };
      return { format: { kind: "currency", currency } };
    }
    return { format: unit === null ? format : { ...format, kind: "number", unit } };
  }
  if (format.kind === "number") {
    return money || (unit !== null && unit !== format.unit) ? "conflict" : { format };
  }
  if (format.kind !== "currency") return { format };
  if (unit !== null) return "conflict";
  // A column of amounts that does not name its currency does not contradict the one the model
  // declares.
  if (named === null) return { format };
  const source = format.currency;
  const own = prepared.input.workspace.currency;
  const agrees =
    (source.kind === "fixed" && source.currency === named) ||
    (source.kind === "workspace" && (own === null || own === named));
  if (!agrees) return "conflict";
  return { format: { ...format, currency: { kind: "fixed", currency: named } } };
}

/**
 * How the figure of a measure is written: what the model says (already with its currency and its
 * unit) and, in what it does not say, the column it aggregates. Counting inherits nothing.
 */
function shownShape(
  prepared: Prepared,
  measure: DataModelAggregateMeasure,
  said: MeasureFormat,
  converts: boolean,
): ColumnShape {
  const { value } = measure;
  let column: DatasetColumn | undefined;
  if (value.agg !== "count_rows" && MAGNITUDE_KEPT.has(value.agg)) {
    const table = ("columnTable" in value ? value.columnTable : undefined) ?? measure.table;
    column = prepared.tables.get(table)?.columns.get(value.column);
  }
  // "Without a thousands separator" is a number: the model's decimals do not give it back the
  // separator.
  const kind = column?.format === "plain" ? "number" : column?.format;
  const format =
    said === undefined || (column?.format === "plain" && said.kind === "number")
      ? (column?.format ?? said?.kind)
      : said.kind;
  // On converting, the column's decimals were those of another currency: those of the new one rule.
  const inherits = !converts && (said === undefined || said.kind === kind);
  const decimals = said?.decimals ?? (inherits ? column?.decimals : undefined);
  return {
    ...(format === undefined || format === null ? {} : { format }),
    ...(decimals === undefined || decimals === null ? {} : { decimals }),
  };
}

const refuse = (reason: DataModelErrorCode, name: string | null = null): never => {
  throw new Refused({ reason, name });
};

/** What a measure needs from its fact table: paths, columns that are seen, currency. */
class MeasurePlanner {
  constructor(
    private readonly engine: Engine,
    private readonly fact: FactPlan,
  ) {}

  /** The path to a table, with everything sound. */
  reach(to: string): Path {
    const { prepared } = this.engine;
    const from = this.fact.table.name;
    const found = prepared.route(from, to);
    if (found.kind === "none") return refuse("grain_not_available", to);
    if (found.kind === "ambiguous") {
      throw modelError("ambiguous_path", {
        from,
        to,
        paths: found.paths.map((steps) => steps.map((step) => step.relation)),
      });
    }
    const broken = found.steps.find((step) => prepared.brokenRelations.has(step.relation));
    if (broken !== undefined || prepared.tables.get(to)?.broken === true) {
      return refuse("unknown_name", broken?.relation ?? to);
    }
    return found.steps;
  }

  /** Whoever asks has to see the column: if not, there is no measure. */
  see(table: string, column: string): void {
    if (ownClass(this.engine.prepared.tables.get(table), column) !== "normal") {
      throw new Restricted();
    }
  }

  /** The date by which a column of the calendar is reached. */
  day(calendar: string, column: string): DateRef {
    const { prepared } = this.engine;
    const { date, table } = this.fact;
    if (date === null || !calendarFits(prepared.model, date.grain, column)) {
      return refuse("grain_not_available", column);
    }
    if (prepared.brokenCalendar || prepared.tables.get(calendar)?.broken === true) {
      return refuse("unknown_name", calendar);
    }
    // What the calendar says of a day says something of the date.
    this.see(table.name, date.column);
    return { path: [], column: date.column, kind: date.kind };
  }

  column(table: string, column: string): ColumnInput {
    const calendar = this.engine.prepared.model.time?.calendar?.table;
    const byDay = table === calendar && table !== this.fact.table.name;
    const day = byDay ? this.day(table, column) : null;
    const path = byDay ? [] : this.reach(table);
    this.see(table, column);
    const type = this.engine.columnType(table, column);
    return { kind: "column", table, path, day, column, type };
  }

  /** Where the currency of each row comes from, or `null` if there is no way of knowing it. */
  currency(source: ModelCurrency): CurrencySource | null {
    if (source.kind === "fixed") return source;
    if (source.kind === "workspace") {
      const own = this.engine.prepared.input.workspace.currency;
      return own === null ? null : { kind: "fixed", currency: own };
    }
    const columns = source.columns.map(({ table, column }) => this.column(table, column));
    return { kind: "columns", columns, fallback: source.fallback ?? null };
  }

  /** Whether an amount in `currency` has to be converted. */
  converts(currency: CurrencySource | null): boolean {
    const { prepared } = this.engine;
    const target = prepared.question.currency;
    if (target === null || (currency?.kind === "fixed" && currency.currency === target)) {
      return false;
    }
    const { rates } = prepared.model;
    if (rates === undefined) return true;
    // The rate is that of the table's own date, whatever date it is cut by.
    if (this.fact.table.definition.date === undefined) return refuse("grain_not_available");
    if (prepared.brokenRates || prepared.tables.get(rates.table)?.broken === true) {
      return refuse("unknown_name", rates.table);
    }
    for (const column of [rates.dateColumn, rates.currencyColumn, rates.valueColumn]) {
      this.see(rates.table, column);
    }
    // Without a currency in the workspace, no row says in which it is: there is nothing to convert.
    return true;
  }

  /** From a snapshot, the minimum or maximum of each date cannot always be averaged. */
  checkOverTime(agg: string, overTime: MeasurePlan["overTime"], type: CommonType): void {
    const orderless = ["date", "datetime", "text", "time", "boolean"].includes(type);
    if (overTime === "average" && orderless && (agg === "min" || agg === "max")) {
      refuse("not_additive_over_time");
    }
  }

  /** Runs `plan`, and what cannot be given comes out said. */
  outcome(plan: () => MeasurePlan): MeasureOutcome {
    if (this.fact.table.broken) {
      const unavailable = { reason: "unknown_name" as const, name: this.fact.table.name };
      return { kind: "unavailable", unavailable };
    }
    if (this.fact.unavailable !== null) {
      return { kind: "unavailable", unavailable: this.fact.unavailable };
    }
    try {
      return { kind: "ok", plan: plan() };
    } catch (error) {
      if (error instanceof Restricted) return { kind: "restricted" };
      if (error instanceof Refused) return { kind: "unavailable", unavailable: error.unavailable };
      throw error;
    }
  }
}

/** A measure that gathers a column. `as`: with which name its result comes back. */
export function planMeasure(
  engine: Engine,
  fact: FactPlan,
  name: string,
  as: string,
): MeasureOutcome {
  const { prepared } = engine;
  const measure = prepared.model.measures[name];
  if (measure === undefined || isFormulaMeasure(measure)) {
    throw modelError("unknown_name", { name });
  }
  if (prepared.brokenMeasures.has(name)) {
    return { kind: "unavailable", unavailable: { reason: "unknown_name", name: null } };
  }
  const planner = new MeasurePlanner(engine, fact);
  return planner.outcome(() => {
    const { value, overTime } = measure;
    let input: ColumnInput | null = null;
    if (value.agg !== "count_rows") {
      const table = ("columnTable" in value ? value.columnTable : undefined) ?? measure.table;
      input = planner.column(table, value.column);
      planner.checkOverTime(value.agg, overTime, input.type);
    }
    // After seeing that the column is not hidden: a clash of units does not give away the one that
    // is not seen.
    const said = measureFormat(prepared, measure);
    if (said === "conflict") {
      return refuse("mixed_units", "column" in value ? value.column : null);
    }
    const { format } = said;
    const money = format?.kind === "currency";
    const currency = money ? planner.currency(format.currency) : null;
    const converts = money && planner.converts(currency);
    const { table } = measure;
    return {
      name: as,
      table,
      agg: value.agg,
      overTime,
      value: input,
      currency,
      converts,
      format,
      shown: shownShape(prepared, measure, format, converts),
    };
  });
}

/** A summary of a formula of the model, with what the measure where it is written says. */
export interface ModelSummary {
  readonly node: FormulaCallNode;
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  /** The currency of the amounts that do not name their own. */
  readonly currency: ModelCurrency | undefined;
  /** How it is joined over time, if its table is of snapshots. */
  readonly overTime: MeasurePlan["overTime"];
}

/** What it summarizes, if its magnitude passes to the result: counting inherits none. */
export function summedMagnitude({ node, kinds }: ModelSummary): FormulaMagnitude | null {
  const [value] = node.args;
  if (!["sum", "average", "min", "max"].includes(node.fn) || value === undefined) return null;
  return kinds.get(value)?.magnitude ?? null;
}

/** A summary of a formula, as one more measure of its table. */
export function planSummary(
  engine: Engine,
  fact: FactPlan,
  summary: ModelSummary,
  as: string,
): MeasureOutcome {
  const planner = new MeasurePlanner(engine, fact);
  const { prepared } = engine;
  const { node, kinds, overTime } = summary;
  return planner.outcome(() => {
    const { definition, name: table } = fact.table;
    const columns = namesIn(node).columns.map((one): FormulaColumnAt => {
      const at = one.table ?? table;
      const { path, day, column, type } = planner.column(at, one.name);
      // With `carry` the date of a row is the day asked for, not the moment of its last change.
      const moved = definition.kind === "snapshot" && definition.gaps === "carry" && at === table;
      if (moved && column === definition.date.column && type !== "date") {
        refuse("grain_not_available", column);
      }
      const dateKind = type === "datetime" ? (prepared.dateKind(at, column) ?? null) : null;
      return { table: at, column, path, day, dateKind };
    });

    const magnitude = summedMagnitude(summary);
    const inverse = magnitude?.per?.kind === "currency";
    const money = inverse || magnitude?.of?.kind === "currency";
    let currency: CurrencySource | null = null;
    if (money) {
      const named = (inverse ? magnitude?.per : magnitude?.of)?.name ?? "";
      if (magnitude?.varies) currency = planner.currency(summary.currency ?? { kind: "workspace" });
      else currency = named === "" ? null : { kind: "fixed", currency: named };
    }
    const converts = money && planner.converts(currency);

    // It is written once here to know whether the source can; for real, when building the query.
    engine.use(table);
    if (engine.dialect.formulas?.barrier === undefined) {
      refuse("formula_not_available", node.fn);
    }
    const empty = emptyOperands(node, (part) => kinds.get(part)?.level === "value");
    const missing = empty === null ? null : { formula: empty, kinds: rowKinds(kinds, empty) };
    const written = inSource(() => {
      const options = formulaOptions(engine, columns, () => "l.c");
      if (missing !== null) formulaSql(missing.formula, { ...options, kinds: missing.kinds });
      return formulaSummarySql(node, { ...options, kinds });
    });
    planner.checkOverTime(written.aggregate, overTime, written.type);
    const value: FormulaInput | null =
      written.value === null
        ? null
        : { kind: "formula", summary: node, kinds, type: written.type, columns, missing, inverse };
    return {
      name: as,
      table,
      agg: written.aggregate,
      overTime,
      value,
      currency,
      converts,
      format: undefined,
      // How a formula is written is said by its measure, not by its summaries.
      shown: {},
    };
  });
}

/**
 * A total that is not money (a count, some units) and that a formula joins with an amount separated by
 * currency: it comes out separated by the same, so that the two parts look at the same rows.
 */
export function separate(
  engine: Engine,
  fact: FactPlan,
  outcome: MeasureOutcome,
  source: ModelCurrency,
): MeasureOutcome {
  if (outcome.kind !== "ok") return outcome;
  const planner = new MeasurePlanner(engine, fact);
  const separated = planner.outcome(() => ({
    ...outcome.plan,
    currency: planner.currency(source),
  }));
  // If its table does not reach the column, it is not known which of its rows go with each
  // currency.
  return separated.kind === "unavailable" && separated.unavailable.reason === "grain_not_available"
    ? { kind: "unavailable", unavailable: { reason: "mixed_units", name: null } }
    : separated;
}

/** The types of a formula per row that was built with the parts of another already checked. */
function rowKinds(
  known: ReadonlyMap<FormulaNode, FormulaKind>,
  formula: FormulaNode,
): ReadonlyMap<FormulaNode, FormulaKind> {
  const types = new Map<string, FormulaKind>();
  const key = (table: string | undefined, name: string) => JSON.stringify([table ?? null, name]);
  for (const [node, kind] of known) {
    if (node.kind === "column") types.set(key(node.table, node.name), kind);
  }
  const checked = checkFormula(formula, {
    // Only the type matters: what each figure is in was already checked.
    column: (name, table) => {
      const kind = types.get(key(table, name));
      return kind ? { type: kind.type, magnitude: null } : null;
    },
    measure: () => null,
    table: () => false,
    variable: () => null,
  });
  if (!checked.ok) throw new AppError("internal", "The warning of a formula is not valid");
  return checked.kinds;
}

/**
 * What the source does not know how to do leaves the measure without a figure, not the question.
 */
function inSource<T>(write: () => T): T {
  try {
    return write();
  } catch (error) {
    if (!(error instanceof AppError) || error.details.reason !== "formula_not_in_source") {
      throw error;
    }
    return refuse("formula_not_available", String(error.details.operation));
  }
}

/** How the source writes the formulas of this question. `read`: how each column is named. */
export function formulaOptions(
  engine: Engine,
  columns: readonly FormulaColumnAt[],
  read: (column: FormulaColumnAt) => string,
): Omit<FormulaSqlOptions, "kinds"> {
  const { settings, timezone } = engine.formulaClock;
  return {
    dialect: engine.dialect,
    settings,
    timezone,
    column: ({ name, table }) => {
      const found = columns.find((one) => one.column === name && one.table === table);
      if (found === undefined) throw modelError("unknown_name", { name });
      const { dateKind } = found;
      if (dateKind === null) return { sql: read(found) };
      return { sql: read(found), datetime: dateKind === "instant" ? "instant" : "clock" };
    },
  };
}

// ── Permissions ───────────────────────────────────────────────────────────────────────────

export interface Restrictions {
  /** Some policy lets no row through for whoever asks. */
  readonly none: boolean;
  readonly paths: readonly { readonly path: Path; readonly filters: readonly RowFilter[] }[];
  readonly calendar: readonly { readonly date: DateRef; readonly filters: readonly RowFilter[] }[];
}

/** The paths the measures and the question walk from the fact table. */
export function usedPaths(fact: FactPlan, measures: readonly MeasurePlan[]): Path[] {
  const paths: Path[] = [];
  const target = (one: Target | null) => {
    if (one === null) return;
    paths.push(one.kind === "calendar" ? one.date.path : one.path);
  };
  for (const cut of fact.cuts) target(cut.target);
  for (const condition of fact.conditions) target(condition.target);
  for (const { value } of measures) {
    if (value?.kind === "column") paths.push(value.path);
    if (value?.kind === "formula") paths.push(...value.columns.map((one) => one.path));
  }
  for (const measure of measures) {
    if (measure.currency?.kind === "columns") {
      for (const one of measure.currency.columns) paths.push(one.path);
    }
  }
  return paths;
}

/**
 * Which rows of the table belong to whoever asks, or `null` if it cannot be known and then nothing
 * is delivered (ADR 0225, permissions 1 to 5). The policies follow the relationships: that of each
 * table reached limits the fact one, through the path that holds by default and besides through the
 * one the question uses; without a default one, through all.
 */
export function restrictionsFor(
  engine: Engine,
  fact: FactPlan,
  used: readonly Path[],
): Restrictions | null {
  const { prepared } = engine;
  const { model } = prepared;
  const { subject } = prepared.input;
  const root = fact.table.name;
  const paths: { path: Path; filters: readonly RowFilter[] }[] = [];
  const calendarAt: { date: DateRef; filters: readonly RowFilter[] }[] = [];
  let none = false;
  // A closed table (a dataset that reads from others that whoever asks does not see whole) limits
  // like a policy that lets nothing through, even if the dataset has no policy of its own.
  const closed = [...prepared.tables.values()].some((table) => table.dataset?.closed === true);
  if (prepared.attributes.length === 0 && !closed) return { none, paths, calendar: calendarAt };

  const reachable = new Set([root]);
  const steps = modelSteps(model);
  const queue = [root];
  for (let i = 0; i < queue.length; i += 1) {
    for (const step of steps) {
      if (step.from !== queue[i] || reachable.has(step.to)) continue;
      reachable.add(step.to);
      queue.push(step.to);
    }
  }
  const calendar = model.time?.calendar;
  const dates = [fact.table.definition.date, fact.date ?? undefined].flatMap((one) =>
    one === undefined ? [] : [one],
  );
  if (calendar !== undefined && dates.length > 0) reachable.add(calendar.table);

  /** Each table already passed through and its path. */
  const passed = new Map<string, Path>();
  for (const path of used) {
    for (let length = 1; length <= path.length; length += 1) {
      const prefix = path.slice(0, length);
      passed.set(pathKey(prefix), prefix);
    }
  }
  const defaults = dataModelPaths(model);
  const covered = new Set<string>();

  for (const name of reachable) {
    const table = prepared.tables.get(name);
    // Without its dataset it is not known what it protects.
    if (table === undefined || table.dataset === null) return null;
    if (table.dataset.closed === true) {
      none = true;
      continue;
    }
    const rules = table.dataset.policy.rows;
    if (rules.length === 0) continue;
    for (const rule of rules) covered.add(rule.attribute);
    const access = table.decision?.rows;
    if (access === undefined || access.kind === "all") continue;
    if (table.broken || (calendar?.table === name && prepared.brokenCalendar)) return null;
    if (access.kind === "none") {
      none = true;
      continue;
    }
    const { filters } = access;
    if (name === root) paths.push({ path: [], filters });
    if (name === calendar?.table) {
      const seen = new Set<string>();
      for (const date of dates) {
        if (seen.has(date.column)) continue;
        seen.add(date.column);
        calendarAt.push({ date: { path: [], column: date.column, kind: date.kind }, filters });
      }
    }
    if (name === root || name === calendar?.table) continue;
    const usual = defaults(root, name);
    let required: Path[];
    if (usual.kind === "one") required = [usual.steps];
    else {
      const all = usual.kind === "ambiguous" ? allSimplePaths(model, root, name) : null;
      if (all === null) return null;
      required = all;
    }
    for (const path of passed.values()) if (path.at(-1)?.to === name) required.push(path);
    const seen = new Set<string>();
    for (const path of required) {
      const key = pathKey(path);
      if (seen.has(key)) continue;
      seen.add(key);
      const broken = path.some(
        (step) =>
          prepared.brokenRelations.has(step.relation) || prepared.tables.get(step.to)?.broken,
      );
      if (broken) return null;
      paths.push({ path, filters });
    }
  }

  for (const attribute of prepared.attributes) {
    if (subject.grants.get(attribute)?.all === true || covered.has(attribute)) continue;
    const open = model.openTables.some((one) => one.table === root && one.attribute === attribute);
    if (!open) return null;
  }
  return { none, paths, calendar: calendarAt };
}
