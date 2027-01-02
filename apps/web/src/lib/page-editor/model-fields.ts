/**
 * What a model offers, read from its document: its metrics and breakdowns, its tables and the
 * columns that join them. The server uses it with what is published, and the screen of the model
 * with what is being changed (ADR 0360).
 */
import type { DatasetColumn, DatasetColumnType } from "@mixto/core";
import {
  type DataModel,
  type DataModelMeasure,
  dataModelMeasureColumns,
  dataModelMeasureRowTables,
  dataModelPaths,
  hasCommonDate,
  isFormulaMeasure,
  measureSets,
  usesComparison,
} from "@mixto/core/data-model";
import type {
  EditorCalculation,
  EditorModelColumn,
  EditorModelField,
  EditorModelLevel,
  EditorModelSet,
  EditorModelTable,
} from "./model";
import { PERIOD_LEVELS } from "./own-columns";

/** What it reads of each column of a dataset. */
export type SourceColumn = Pick<DatasetColumn, "name" | "type"> & {
  readonly unit?: string | null | undefined;
};

/**
 * For one metric, the dimensions that reach all the tables it computes over, each with the dataset
 * columns it is there: a dimension is one column, and the common date, the date of each table.
 */
function cutsOf(model: DataModel): (measure: string) => NonNullable<EditorModelField["cuts"]> {
  const pathBetween = dataModelPaths(model);
  const sourceOf = (table: string, column: string) => {
    const datasetId = model.tables[table]?.datasetId;
    return datasetId === undefined ? null : { datasetId: datasetId.toLowerCase(), column };
  };
  return (measure) => {
    const tables = dataModelMeasureRowTables(model, measure) ?? [];
    if (tables.length === 0) return {};
    const cuts = Object.entries(model.dimensions).flatMap(([name, dimension]) => {
      const reached = tables.every((from) => pathBetween(from, dimension.table).kind === "one");
      const source = sourceOf(dimension.table, dimension.column);
      return reached && source !== null ? [[name, [source]] as const] : [];
    });
    const { time } = model;
    const dates = tables.map((table) => {
      const found = model.tables[table];
      const column = found === undefined || !("date" in found) ? undefined : found.date?.column;
      return column === undefined ? null : sourceOf(table, column);
    });
    const dated = dates.flatMap((one) => (one === null ? [] : [one]));
    return Object.fromEntries([
      ...cuts,
      ...(time !== undefined && dated.length === tables.length
        ? [[time.dimension, dated] as const]
        : []),
    ]);
  };
}

/** What a metric does, as whoever chooses it reads it. */
function calculationOf(measure: DataModelMeasure): EditorCalculation {
  if (isFormulaMeasure(measure)) {
    return { kind: "formula", formula: measure.value.formula };
  }
  const { value, table } = measure;
  if (value.agg === "count_rows") {
    return { kind: "aggregate", agg: value.agg, table, column: null };
  }
  const owner = "columnTable" in value ? value.columnTable : undefined;
  return { kind: "aggregate", agg: value.agg, table: owner ?? table, column: value.column };
}

/** The date of each table that has one: what the common date cuts by. */
const datesOf = (model: DataModel): EditorModelColumn[] =>
  Object.entries(model.tables).flatMap(([table, one]) =>
    "date" in one && one.date !== undefined ? [{ table, column: one.date.column }] : [],
  );

/** The tables of a model, in the order it declares them. */
export function modelTables(model: DataModel): EditorModelTable[] {
  const pathBetween = dataModelPaths(model);
  const names = Object.keys(model.tables);
  return Object.entries(model.tables).map(([name, table]) => {
    const date = "date" in table ? (table.date?.column ?? null) : null;
    const reaches = names.filter((to) => to !== name && pathBetween(name, to).kind === "one");
    const sameDate =
      date === null
        ? []
        : Object.values(model.relations).flatMap(({ from, to, on }) =>
            from === name && reaches.includes(to)
              ? on.flatMap((pair) => (pair.from === date ? [{ table: to, column: pair.to }] : []))
              : [],
          );
    return {
      name,
      label: table.label ?? null,
      description: table.description ?? null,
      datasetId: table.datasetId.toLowerCase(),
      reaches,
      date,
      ...(sameDate.length > 0 ? { sameDate } : {}),
      ...(table.kind === "snapshot" ? { snapshot: true } : {}),
    };
  });
}

/** The sets of a model, as whoever builds a page chooses them. */
export const modelSets = (model: DataModel): EditorModelSet[] =>
  Object.entries(model.sets ?? {}).map(([name, { label, description }]) => ({
    name,
    label: label ?? name,
    description: description ?? null,
  }));

/** The columns that join one table with another, on both sides and only once. */
export function modelJoins(model: DataModel): EditorModelColumn[] {
  const all = Object.values(model.relations).flatMap(({ from, to, on }) =>
    on.flatMap((pair) => [
      { table: from, column: pair.from },
      { table: to, column: pair.to },
    ]),
  );
  return [...new Map(all.map((one) => [JSON.stringify([one.table, one.column]), one])).values()];
}

/**
 * The metrics and breakdowns of a model, as whoever builds a page chooses them: by their visible name,
 * with the common date before the other breakdowns. What points to a column its dataset no longer
 * brings is left out: it could not be drawn. `datasets` brings the columns of each one, by its id.
 */
export function modelFields(
  model: DataModel,
  datasets: ReadonlyMap<string, readonly SourceColumn[]>,
  order: Intl.Collator,
): EditorModelField[] {
  const byLabel = (a: EditorModelField, b: EditorModelField) =>
    order.compare(a.label, b.label) || order.compare(a.name, b.name);
  const columnOf = (table: string, column: string) => {
    const datasetId = model.tables[table]?.datasetId;
    if (datasetId === undefined) return null;
    return datasets.get(datasetId)?.find((one) => one.name === column) ?? null;
  };
  const columnType = (table: string, column: string): DatasetColumnType | null =>
    columnOf(table, column)?.type ?? null;
  // What it says of itself or, if it adds up a column, what that one is measured in.
  const unitOf = (measure: DataModelMeasure): string | null => {
    const { format } = measure;
    if (format?.kind === "percent") return "%";
    if (format?.kind === "currency") {
      // One of a formula comes out of its columns, and so does its currency.
      const source = "currency" in format ? format.currency : null;
      return source?.kind === "fixed" ? source.currency : null;
    }
    if (format?.unit !== undefined) return format.unit;
    const how = calculationOf(measure);
    if (how.kind === "formula" || how.column === null || how.agg.startsWith("count")) return null;
    return columnOf(how.table, how.column)?.unit ?? null;
  };
  const cutsFor = cutsOf(model);
  const measures = Object.entries(model.measures).map(([name, measure]): EditorModelField => {
    // Offers to choose a currency: an amount from a formula, or one whose currency changes per row.
    const money = isFormulaMeasure(measure)
      ? measure.format?.kind === "currency" || measure.value.currency?.kind === "column"
      : measure.format?.kind === "currency" && measure.format.currency.kind === "column";
    return {
      name,
      label: measure.label ?? name,
      description: measure.description ?? null,
      role: "measure",
      type: "decimal",
      levels: [],
      levelRequired: false,
      money,
      unit: unitOf(measure),
      cuts: cutsFor(name),
      calculation: calculationOf(measure),
      columns: dataModelMeasureColumns(model, name) ?? [],
      tables: dataModelMeasureRowTables(model, name) ?? [],
      ...(usesComparison(model, name) ? { compares: true as const } : {}),
      ...(measureSets(model, name).length > 0 ? { within: true as const } : {}),
    };
  });
  const { time } = model;
  const dates: EditorModelField[] = [];
  // Without a table that says its date, there is none to cut by.
  if (time !== undefined && hasCommonDate(model)) {
    const own = (time.calendar?.levels ?? []).flatMap((level): EditorModelLevel[] => {
      const type = columnType(time.calendar?.table ?? "", level.column);
      return type === null ? [] : [{ name: level.name, label: level.label ?? level.name, type }];
    });
    dates.push({
      name: time.dimension,
      label: time.label ?? time.dimension,
      description: time.description ?? null,
      role: "dimension",
      type: "date",
      levels: [...PERIOD_LEVELS, ...own],
      levelRequired: true,
      money: false,
      columns: datesOf(model),
    });
  }
  const cuts = Object.entries(model.dimensions).flatMap(([name, dimension]): EditorModelField[] => {
    const type = columnType(dimension.table, dimension.column);
    if (type === null) return [];
    return [
      {
        name,
        label: dimension.label ?? name,
        description: dimension.description ?? null,
        role: "dimension",
        type,
        levels: dimension.date === undefined ? [] : PERIOD_LEVELS,
        levelRequired: false,
        money: false,
        columns: [{ table: dimension.table, column: dimension.column }],
      },
    ];
  });
  return [...measures.sort(byLabel), ...dates, ...cuts.sort(byLabel)];
}
