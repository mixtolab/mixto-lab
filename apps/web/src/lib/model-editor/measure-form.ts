/**
 * The form of a metric: from the saved measure to what is seen, and back. What the form does not
 * show (the column of another table, currencies of several columns, the currency of a formula) is
 * kept just as it was.
 */
import type { DatasetColumn } from "@mixto/core";
import {
  checkDataModel,
  type DataModel,
  type DataModelAggregateMeasure,
  type DataModelMeasure,
  isFormulaMeasure,
} from "@mixto/core/data-model";
import { namesIn, parseFormula, printFormula } from "@mixto/core/formula";
import type { NewMeasure } from "../model-map/address";

export const AGGREGATIONS = [
  "sum",
  "avg",
  "count_rows",
  "count_distinct",
  "count",
  "min",
  "max",
] as const;
export type Aggregation = (typeof AGGREGATIONS)[number];

export const OVER_TIME = ["last", "first", "average"] as const;
export type OverTime = (typeof OVER_TIME)[number];

export type FormatKind = "auto" | "number" | "percent" | "currency";
export type MoneyFrom = "workspace" | "fixed" | "column";

export interface MeasureForm {
  label: string;
  description: string;
  mode: "simple" | "formula";
  table: string;
  agg: Aggregation;
  column: string;
  formula: string;
  overTime: OverTime;
  /** The set it looks only at; empty, everything; `SEVERAL_SETS`, those it already had together. */
  within: string;
  format: FormatKind;
  /** Empty: automatic. */
  decimals: string;
  unit: string;
  /**
   * The person chose the currency (or it comes saved). If not, the column sets it and follows it on
   * changing columns.
   */
  moneyByHand: boolean;
  moneyFrom: MoneyFrom;
  moneyCode: string;
  /**
   * The `table` and `column` of the one that says the currency, as JSON; empty if there is none.
   */
  moneyColumn: string;
}

/** A measure may look at several sets at once, which is only written in the document: it is kept. */
export const SEVERAL_SETS = "*";

export const columnKey = (table: string, column: string): string => JSON.stringify([table, column]);

const readColumnKey = (key: string): { table: string; column: string } | null => {
  if (key === "") return null;
  const [table, column] = JSON.parse(key) as [string, string];
  return { table, column };
};

export function emptyMeasureForm(model: DataModel, currency: string | undefined): MeasureForm {
  return {
    label: "",
    description: "",
    mode: "simple",
    table: Object.keys(model.tables)[0] ?? "",
    agg: "sum",
    column: "",
    formula: "",
    overTime: "last",
    within: "",
    format: "auto",
    decimals: "",
    unit: "",
    moneyByHand: false,
    moneyFrom: "workspace",
    moneyCode: currency ?? "",
    moneyColumn: "",
  };
}

/** One that is started with what was said of it in another place. */
export const startedMeasureForm = (
  model: DataModel,
  currency: string | undefined,
  started: NewMeasure | undefined,
): MeasureForm => ({
  ...emptyMeasureForm(model, currency),
  ...(started === undefined
    ? {}
    : {
        label: started.name,
        mode: "formula",
        formula: started.formula,
        ...(started.percent ? { format: "percent" } : {}),
      }),
});

export function measureForm(
  model: DataModel,
  name: string,
  measure: DataModelMeasure,
  currency: string | undefined,
): MeasureForm {
  const form = emptyMeasureForm(model, currency);
  form.label = measure.label ?? name;
  form.description = measure.description ?? "";
  form.overTime = measure.overTime ?? "last";
  const [only, ...others] = measure.sets ?? [];
  form.within = others.length > 0 ? SEVERAL_SETS : (only ?? "");
  const format = measure.format;
  if (format) {
    form.format = format.kind;
    form.decimals = format.decimals === undefined ? "" : String(format.decimals);
    if (format.kind === "number") form.unit = format.unit ?? "";
  }
  const source = isFormulaMeasure(measure)
    ? measure.value.currency
    : measure.format?.kind === "currency"
      ? measure.format.currency
      : undefined;
  if (source) {
    // The workspace one is what every metric starts with: it does not count as chosen.
    form.moneyByHand = source.kind !== "workspace";
    form.moneyFrom = source.kind;
    if (source.kind === "fixed") form.moneyCode = source.currency;
    const first = source.kind === "column" ? source.columns[0] : undefined;
    if (first) form.moneyColumn = columnKey(first.table, first.column);
  }
  if (isFormulaMeasure(measure)) {
    form.mode = "formula";
    form.formula = printFormula(measure.value.formula);
  } else {
    form.table = measure.table;
    form.agg = measure.value.agg;
    form.column = "column" in measure.value ? measure.value.column : "";
  }
  return form;
}

const columnCurrency = (column: DatasetColumn | undefined): string | null =>
  column?.format === "currency" ? column.currency : null;

/**
 * The currency nobody chose is set by the column: with another, the metric could not be calculated.
 * Without a column or without a currency of its own it goes back to that of the workspace. What was
 * chosen by hand is not touched.
 */
export function withColumnMoney(
  form: MeasureForm,
  column: DatasetColumn | undefined,
  currency: string | undefined,
): MeasureForm {
  if (form.moneyByHand) return form;
  const own = form.mode === "simple" && form.format === "currency" ? columnCurrency(column) : null;
  return own === null
    ? { ...form, moneyFrom: "workspace", moneyCode: currency ?? "" }
    : { ...form, moneyFrom: "fixed", moneyCode: own };
}

/** On opening a saved metric: a currency equal to that of its column was set by the column. */
export function openedMeasureForm(
  form: MeasureForm,
  column: DatasetColumn | undefined,
): MeasureForm {
  const fromColumn =
    form.mode === "simple" &&
    form.moneyFrom === "fixed" &&
    columnCurrency(column) === form.moneyCode;
  return fromColumn ? { ...form, moneyByHand: false } : form;
}

export type BuiltMeasure =
  | { ok: true; measure: DataModelMeasure }
  | { ok: false; reason: "incomplete" }
  | { ok: false; reason: "formula"; at: number };

type Money = Extract<
  NonNullable<DataModelAggregateMeasure["format"]>,
  { kind: "currency" }
>["currency"];

function moneyOf(form: MeasureForm, before: Money | undefined): Money | null {
  if (form.moneyFrom === "workspace") return { kind: "workspace" };
  if (form.moneyFrom === "fixed") {
    const currency = form.moneyCode.trim().toUpperCase();
    return /^[A-Z]{3}$/.test(currency) ? { kind: "fixed", currency } : null;
  }
  const chosen = readColumnKey(form.moneyColumn);
  if (!chosen) return null;
  // If the first column did not change, those it had behind and the fallback one stay.
  const first = before?.kind === "column" ? before.columns[0] : undefined;
  if (before && first && first.table === chosen.table && first.column === chosen.column) {
    return before;
  }
  return { kind: "column", columns: [chosen] };
}

/** The column of a model table, if the editor has its dataset at hand. */
export type ColumnOf = (table: string, column: string) => DatasetColumn | undefined;

/**
 * Whether the formula can be told a currency: it has to read a money column. Without that the
 * currency is that of the metrics it joins, or none, and the model is not published if it says one
 * that no column takes. A column that is not known counts as money, so as not to delete what is
 * saved without knowing.
 */
export function formulaTakesCurrency(formula: string, columnOf?: ColumnOf): boolean {
  const parsed = parseFormula(formula, { kind: "model" });
  if (!parsed.ok) return false;
  return namesIn(parsed.formula).columns.some(({ table, name }) => {
    if (table === undefined) return false;
    const column = columnOf?.(table, name);
    return column === undefined || column.format === "currency";
  });
}

/**
 * The measure the form says. `before` is the one being edited, and `overSnapshots` whether the
 * measure joins snapshots, which is when it has to say how they are joined across dates.
 */
export function buildMeasure(
  form: MeasureForm,
  before: DataModelMeasure | undefined,
  overSnapshots: boolean,
  columnOf?: ColumnOf,
): BuiltMeasure {
  const label = form.label.trim();
  if (label === "") return { ok: false, reason: "incomplete" };
  const described = {
    label,
    ...(form.description.trim() === "" ? {} : { description: form.description.trim() }),
  };
  const overTime = overSnapshots ? { overTime: form.overTime } : {};
  const kept = form.within === SEVERAL_SETS ? before?.sets : undefined;
  const sets = form.within === "" || form.within === SEVERAL_SETS ? kept : [form.within];
  const within = sets === undefined ? {} : { sets };
  const decimals = form.decimals === "" ? {} : { decimals: Number(form.decimals) };
  const unit = form.unit.trim() === "" ? {} : { unit: form.unit.trim() };

  if (form.mode === "formula") {
    const parsed = parseFormula(form.formula, { kind: "model" });
    if (!parsed.ok) return { ok: false, reason: "formula", at: parsed.at + 1 };
    const previous = before && isFormulaMeasure(before) ? before.value.currency : undefined;
    const takes = formulaTakesCurrency(form.formula, columnOf);
    let money: Money | null | undefined = takes ? previous : undefined;
    if (form.format === "currency" && takes) {
      money = moneyOf(form, previous);
      if (money === null) return { ok: false, reason: "incomplete" };
      // Without saying it, a formula already uses that of the workspace: nothing extra is written.
      if (money.kind === "workspace" && previous === undefined) money = undefined;
    }
    const format =
      form.format === "auto"
        ? undefined
        : form.format === "number"
          ? { kind: "number" as const, ...decimals, ...unit }
          : { kind: form.format, ...decimals };
    return {
      ok: true,
      measure: {
        ...described,
        value: {
          kind: "formula",
          formula: parsed.formula,
          ...(money ? { currency: money } : {}),
        },
        ...(format ? { format } : {}),
        ...overTime,
        ...within,
      },
    };
  }

  if (form.table === "") return { ok: false, reason: "incomplete" };
  if (form.agg !== "count_rows" && form.column === "") return { ok: false, reason: "incomplete" };
  const previous = before && !isFormulaMeasure(before) ? before : undefined;
  let value: DataModelAggregateMeasure["value"];
  if (form.agg === "count_rows") value = { kind: "aggregate", agg: "count_rows" };
  else if (form.agg === "sum" || form.agg === "avg" || form.agg === "count") {
    value = { kind: "aggregate", agg: form.agg, column: form.column };
  } else {
    const kept =
      previous && "columnTable" in previous.value && previous.value.column === form.column
        ? previous.value.columnTable
        : undefined;
    value = {
      kind: "aggregate",
      agg: form.agg,
      column: form.column,
      ...(kept === undefined ? {} : { columnTable: kept }),
    };
  }
  let format: DataModelAggregateMeasure["format"];
  if (form.format === "number") format = { kind: "number", ...decimals, ...unit };
  else if (form.format === "percent") format = { kind: "percent", ...decimals };
  else if (form.format === "currency") {
    const source = previous?.format?.kind === "currency" ? previous.format.currency : undefined;
    const money = moneyOf(form, source);
    if (money === null) return { ok: false, reason: "incomplete" };
    format = { kind: "currency", currency: money, ...decimals };
  }
  return {
    ok: true,
    measure: {
      ...described,
      table: form.table,
      value,
      ...(format ? { format } : {}),
      ...overTime,
      ...within,
    },
  };
}

/**
 * Whether the measure joins snapshots and therefore has to say how they are joined across dates. The
 * same rule that checks the model on saving decides it, on the already read measure: the text of a
 * formula is not enough.
 */
export function needsOverTime(model: DataModel, name: string, measure: DataModelMeasure): boolean {
  const { overTime: _overTime, ...bare } = measure;
  const candidate = { ...model, measures: { ...model.measures, [name]: bare } };
  const path = `/measures/${name}/overTime`;
  return checkDataModel(candidate).some(
    (problem) => problem.path === path && problem.reason === "over_time_required",
  );
}
