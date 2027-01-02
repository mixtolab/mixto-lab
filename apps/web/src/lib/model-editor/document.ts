/**
 * Change the document of a model from its editor (F5a task 5). They are pure functions over the
 * document: the screen uses them and the server checks the result on saving, with its own rules.
 * Nothing here invents a value that whoever builds the model has not seen.
 */

import type { DatasetColumn, DatasetColumnType } from "@mixto/core";
import {
  type DataModel,
  type DataModelDateKind,
  type DataModelMeasure,
  type DataModelSet,
  type DataModelTable,
  isFormulaMeasure,
} from "@mixto/core/data-model";
import { namesIn } from "@mixto/core/formula";

/** What identifies a piece inside the document: the key of its map. */
const NAME_MAX = 40;

/**
 * The internal name of a piece from how the person called it: lowercase, without accents and with
 * underscores, without repeating those there already are. Widgets and formulas name it that way,
 * which is why it does not change on changing the title.
 */
export function nameFor(label: string, taken: ReadonlySet<string>): string {
  const plain = label
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const base = (/^[a-z]/.test(plain) ? plain : `n_${plain}`).slice(0, NAME_MAX).replace(/_+$/g, "");
  if (!taken.has(base)) return base;
  for (let at = 2; ; at += 1) {
    const suffix = `_${at}`;
    const candidate = `${base.slice(0, NAME_MAX - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Measures, cutoffs and the common date are asked for in the same place: they share names. */
export function askedNames(model: DataModel): Set<string> {
  return new Set([
    ...Object.keys(model.measures),
    ...Object.keys(model.dimensions),
    ...(model.time ? [model.time.dimension] : []),
  ]);
}

const without = <T>(map: Readonly<Record<string, T>>, name: string): Record<string, T> =>
  Object.fromEntries(Object.entries(map).filter(([key]) => key !== name));

/**
 * What uses a piece: it is shown before removing it, because it would be left pointing at nothing.
 */
export interface Use {
  readonly kind: "relation" | "dimension" | "measure" | "set" | "hierarchy" | "calendar" | "rates";
  readonly name: string;
}

const measureTables = (measure: DataModelMeasure): string[] => {
  if (!isFormulaMeasure(measure)) {
    const { value } = measure;
    const other = "columnTable" in value && value.columnTable ? [value.columnTable] : [];
    const money =
      measure.format?.kind === "currency" && measure.format.currency.kind === "column"
        ? measure.format.currency.columns.map((one) => one.table)
        : [];
    return [measure.table, ...other, ...money];
  }
  const { columns, tables } = namesIn(measure.value.formula);
  const money =
    measure.value.currency?.kind === "column"
      ? measure.value.currency.columns.map((one) => one.table)
      : [];
  return [
    ...tables.map((one) => one.name),
    ...columns.flatMap(({ table }) => (table === undefined ? [] : [table])),
    ...money,
  ];
};

export function usesOfTable(model: DataModel, table: string): Use[] {
  const uses: Use[] = [];
  for (const [name, relation] of Object.entries(model.relations)) {
    if (relation.from === table || relation.to === table) uses.push({ kind: "relation", name });
  }
  for (const [name, dimension] of Object.entries(model.dimensions)) {
    if (dimension.table === table) uses.push({ kind: "dimension", name });
  }
  for (const [name, measure] of Object.entries(model.measures)) {
    if (measureTables(measure).includes(table)) uses.push({ kind: "measure", name });
  }
  if (model.time?.calendar?.table === table) uses.push({ kind: "calendar", name: table });
  if (model.rates?.table === table) uses.push({ kind: "rates", name: table });
  return uses;
}

export function usesOfDimension(model: DataModel, dimension: string): Use[] {
  const uses: Use[] = [];
  for (const [name, hierarchy] of Object.entries(model.hierarchies)) {
    if (hierarchy.levels.includes(dimension)) uses.push({ kind: "hierarchy", name });
  }
  for (const [name, measure] of Object.entries(model.measures)) {
    if (!isFormulaMeasure(measure)) continue;
    const cuts = namesIn(measure.value.formula).columns;
    if (cuts.some((one) => one.table === undefined && one.name === dimension)) {
      uses.push({ kind: "measure", name });
    }
  }
  for (const [name, set] of Object.entries(model.sets ?? {})) {
    if (set.dimension === dimension) uses.push({ kind: "set", name });
  }
  return uses;
}

export function usesOfMeasure(model: DataModel, measure: string): Use[] {
  return [
    ...Object.entries(model.measures).flatMap(([name, other]) =>
      name !== measure &&
      isFormulaMeasure(other) &&
      namesIn(other.value.formula).measures.some((one) => one.name === measure)
        ? [{ kind: "measure" as const, name }]
        : [],
    ),
    ...Object.entries(model.sets ?? {}).flatMap(([name, { has }]) =>
      has === measure ? [{ kind: "set" as const, name }] : [],
    ),
  ];
}

/** The measures that look only at that set. */
export const usesOfSet = (model: DataModel, set: string): Use[] =>
  Object.entries(model.measures).flatMap(([name, { sets }]) =>
    sets?.includes(set) ? [{ kind: "measure" as const, name }] : [],
  );

export function removeTable(model: DataModel, table: string): DataModel {
  return {
    ...model,
    tables: without(model.tables, table),
    openTables: model.openTables.filter((one) => one.table !== table),
  };
}

export const removeRelation = (model: DataModel, name: string): DataModel => ({
  ...model,
  relations: without(model.relations, name),
});

export const removeDimension = (model: DataModel, name: string): DataModel => ({
  ...model,
  dimensions: without(model.dimensions, name),
});

export const removeMeasure = (model: DataModel, name: string): DataModel => ({
  ...model,
  measures: without(model.measures, name),
});

export const withSet = (model: DataModel, name: string, set: DataModelSet): DataModel => ({
  ...model,
  sets: { ...model.sets, [name]: set },
});

/** A model without any set is the same as one that never had them. */
export function removeSet(model: DataModel, name: string): DataModel {
  const { sets, ...rest } = model;
  const left = without(sets ?? {}, name);
  return Object.keys(left).length === 0 ? rest : { ...rest, sets: left };
}

/**
 * Says how the time of a date column comes in all the places that name it: the column belongs to the
 * dataset, and declared in two ways the model cannot be saved.
 */
export function withDateKind(
  model: DataModel,
  datasetId: string,
  column: string,
  kind: DataModelDateKind,
): DataModel {
  const tables = new Set(
    Object.entries(model.tables).flatMap(([name, table]) =>
      table.datasetId === datasetId ? [name] : [],
    ),
  );
  const set = <T extends { column: string }>(date: T): T =>
    date.column === column ? { ...date, kind } : date;
  const inColumn = (table: string, name: string) => tables.has(table) && name === column;
  const { rates } = model;
  return {
    ...model,
    // The validity of a relation and the date of the rates also declare the column.
    relations: Object.fromEntries(
      Object.entries(model.relations).map(([name, relation]) => {
        const { from, to, validity } = relation;
        if (!validity) return [name, relation];
        const range = inColumn(to, validity.since) || inColumn(to, validity.until);
        const at = inColumn(from, validity.at.column);
        return [
          name,
          {
            ...relation,
            validity: {
              ...validity,
              ...(range ? { kind } : {}),
              ...(at ? { at: { ...validity.at, kind } } : {}),
            },
          },
        ];
      }),
    ),
    ...(rates && inColumn(rates.table, rates.dateColumn)
      ? { rates: { ...rates, dateKind: kind } }
      : {}),
    tables: Object.fromEntries(
      Object.entries(model.tables).map(([name, table]) => {
        if (!tables.has(name)) return [name, table];
        if (table.kind === "snapshot") return [name, { ...table, date: set(table.date) }];
        const { date, otherDates } = table;
        return [
          name,
          {
            ...table,
            ...(date ? { date: set(date) } : {}),
            ...(otherDates
              ? {
                  otherDates: Object.fromEntries(
                    Object.entries(otherDates).map(([other, one]) => [other, set(one)]),
                  ),
                }
              : {}),
          },
        ];
      }),
    ),
    dimensions: Object.fromEntries(
      Object.entries(model.dimensions).map(([name, dimension]) => [
        name,
        dimension.date && tables.has(dimension.table) && dimension.column === column
          ? { ...dimension, date: kind }
          : dimension,
      ]),
    ),
  };
}

/** The types that can be equated between two tables. */
const family = (type: DatasetColumnType): string =>
  type === "integer" || type === "decimal" || type === "float" ? "number" : type;

/** What is read of a column to know what it can be used for. */
type TypedColumn = Pick<DatasetColumn, "name" | "type">;

export const isDateColumn = (column: Pick<DatasetColumn, "type">): boolean =>
  column.type === "date" || column.type === "datetime";

export const isNumberColumn = (column: Pick<DatasetColumn, "type">): boolean =>
  family(column.type) === "number";

/**
 * The table as snapshots, each row told apart within a date by those columns; `null` if there is no
 * date or no column: which ones they are is not known from their names, and it is not made up.
 */
export function asSnapshots(
  table: DataModelTable,
  date: DataModelTable["date"],
  key: readonly string[],
): DataModelTable | null {
  const own = key.filter((column) => column !== date?.column);
  if (date === undefined || own.length === 0) return null;
  const { label, description, datasetId, params } = table;
  const gaps = table.kind === "snapshot" ? table.gaps : "none";
  return { label, description, datasetId, params, kind: "snapshot", date, key: own, gaps };
}

/** The table with those columns as what tells its rows apart. A list can do without; snapshots, not. */
export function withKey(table: DataModelTable, key: readonly string[]): DataModelTable {
  if (table.kind === "snapshot") return asSnapshots(table, table.date, key) ?? table;
  const { key: _key, ...rest } = table;
  return key.length === 0 ? rest : { ...rest, key: [...key] };
}

export interface RelationSuggestion {
  readonly from: string;
  readonly to: string;
  readonly column: string;
}

/**
 * Relations that could be declared: two tables with a column of the same name and type, where on
 * the arrival one that column is its key, or where the arrival one is a list (without a date) and
 * the departure one has a date. They are only suggestions: none is added without the person
 * choosing it.
 */
export function suggestRelations(
  model: DataModel,
  columnsOf: (table: string) => readonly TypedColumn[],
): RelationSuggestion[] {
  const related = new Set(
    Object.values(model.relations).map((one) => JSON.stringify([one.from, one.to].sort())),
  );
  const calendar = model.time?.calendar?.table;
  const found: RelationSuggestion[] = [];
  const tables = Object.entries(model.tables);
  for (const [from, source] of tables) {
    for (const [to, target] of tables) {
      if (from === to || to === calendar || from === calendar) continue;
      if (related.has(JSON.stringify([from, to].sort()))) continue;
      const theirs = new Map(columnsOf(to).map((column) => [column.name, column]));
      for (const column of columnsOf(from)) {
        const match = theirs.get(column.name);
        if (!match || family(match.type) !== family(column.type) || isDateColumn(column)) continue;
        const isKey = target.kind === "rows" && target.key?.join("\n") === column.name;
        const isList =
          target.kind === "rows" &&
          target.key === undefined &&
          target.date === undefined &&
          source.date !== undefined;
        const alreadyKey = source.kind === "rows" && source.key?.join("\n") === column.name;
        if ((isKey && !alreadyKey) || isList) {
          found.push({ from, to, column: column.name });
          break;
        }
      }
    }
  }
  return found;
}

/** Where a problem is, according to its path in the document. */
export type ProblemSection =
  | "tables"
  | "relations"
  | "dimensions"
  | "hierarchies"
  | "measures"
  | "sets"
  | "time"
  | "rates"
  | "openTables"
  | "document";

const SECTIONS: readonly string[] = [
  "tables",
  "relations",
  "dimensions",
  "hierarchies",
  "measures",
  "sets",
  "time",
  "rates",
  "openTables",
];

const isSection = (value: string): value is ProblemSection => SECTIONS.includes(value);

export function problemPlace(path: string): { section: ProblemSection; name: string | null } {
  const [, first = "", second] = path
    .split("/")
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
  if (!isSection(first)) return { section: "document", name: null };
  const named = first !== "time" && first !== "rates" && first !== "openTables";
  return { section: first, name: named ? (second ?? null) : null };
}
