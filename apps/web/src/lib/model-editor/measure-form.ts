/**
 * El formulario de una métrica: de la medida guardada a lo que se ve, y de vuelta. Lo que el
 * formulario no muestra (la columna de otra tabla, las monedas de varias columnas, la moneda de una
 * fórmula) se conserva tal cual estaba.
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
  format: FormatKind;
  /** Vacío: automáticos. */
  decimals: string;
  unit: string;
  /**
   * La persona eligió la moneda (o viene guardada). Si no, la pone la columna y la sigue al cambiar
   * de columna.
   */
  moneyByHand: boolean;
  moneyFrom: MoneyFrom;
  moneyCode: string;
  /** `tabla` y `columna` de la que dice la moneda, como JSON; vacío si no hay. */
  moneyColumn: string;
}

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
    format: "auto",
    decimals: "",
    unit: "",
    moneyByHand: false,
    moneyFrom: "workspace",
    moneyCode: currency ?? "",
    moneyColumn: "",
  };
}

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
    // La del espacio es con la que parte toda métrica: no cuenta como elegida.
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
 * La moneda que nadie eligió la pone la columna: con otra, la métrica no se podría calcular. Sin
 * columna o sin moneda propia vuelve a la del espacio. Lo elegido a mano no se toca.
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

/** Al abrir una métrica guardada: una moneda igual a la de su columna la puso la columna. */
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
  // Si la primera columna no cambió, se quedan las que tenía detrás y la de respaldo.
  const first = before?.kind === "column" ? before.columns[0] : undefined;
  if (before && first && first.table === chosen.table && first.column === chosen.column) {
    return before;
  }
  return { kind: "column", columns: [chosen] };
}

/** La columna de una tabla del modelo, si el editor tiene su dataset a mano. */
export type ColumnOf = (table: string, column: string) => DatasetColumn | undefined;

/**
 * Si a la fórmula se le puede decir una moneda: tiene que leer una columna de dinero. Sin eso la
 * moneda es la de las métricas que junta, o ninguna, y el modelo no se publica si dice una que
 * ninguna columna toma. Una columna que no se conoce cuenta como de dinero, para no borrar lo
 * guardado sin saber.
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
 * La medida que dice el formulario. `before` es la que se está editando, y `overSnapshots` si la
 * medida junta fotos, que es cuando hay que decir cómo se juntan entre fechas.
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
      // Sin decirlo, una fórmula ya usa la del espacio: no se escribe de más.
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
    },
  };
}

/**
 * Si la medida junta fotos y por eso tiene que decir cómo se juntan entre fechas. Lo decide la misma
 * regla que revisa el modelo al guardar, sobre la medida ya leída: el texto de una fórmula no basta.
 */
export function needsOverTime(model: DataModel, name: string, measure: DataModelMeasure): boolean {
  const { overTime: _overTime, ...bare } = measure;
  const candidate = { ...model, measures: { ...model.measures, [name]: bare } };
  const path = `/measures/${name}/overTime`;
  return checkDataModel(candidate).some(
    (problem) => problem.path === path && problem.reason === "over_time_required",
  );
}
