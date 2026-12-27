/**
 * Cambiar el documento de un modelo desde su editor (F5a tarea 5). Son funciones puras sobre el
 * documento: la pantalla las usa y el servidor revisa el resultado al guardar, con sus propias
 * reglas. Nada de aquí inventa un valor que quien arma el modelo no haya visto.
 */

import type { DatasetColumn, DatasetColumnType } from "@mixto/core";
import {
  type DataModel,
  type DataModelDateKind,
  type DataModelMeasure,
  isFormulaMeasure,
} from "@mixto/core/data-model";
import { namesIn } from "@mixto/core/formula";

/** Lo que identifica a una pieza dentro del documento: la clave de su mapa. */
const NAME_MAX = 40;

/**
 * El nombre interno de una pieza a partir de cómo la llamó la persona: minúsculas, sin tildes y con
 * guion bajo, sin repetir los que ya hay. Los widgets y las fórmulas la nombran así, por eso no
 * cambia al cambiar el título.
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

/** Las medidas, los cortes y la fecha común se piden en el mismo lugar: comparten nombres. */
export function askedNames(model: DataModel): Set<string> {
  return new Set([
    ...Object.keys(model.measures),
    ...Object.keys(model.dimensions),
    ...(model.time ? [model.time.dimension] : []),
  ]);
}

const without = <T>(map: Readonly<Record<string, T>>, name: string): Record<string, T> =>
  Object.fromEntries(Object.entries(map).filter(([key]) => key !== name));

/** Qué usa una pieza: se muestra antes de quitarla, porque quedaría apuntando a nada. */
export interface Use {
  readonly kind: "relation" | "dimension" | "measure" | "hierarchy" | "calendar" | "rates";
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
  return uses;
}

export function usesOfMeasure(model: DataModel, measure: string): Use[] {
  return Object.entries(model.measures).flatMap(([name, other]) =>
    name !== measure &&
    isFormulaMeasure(other) &&
    namesIn(other.value.formula).measures.some((one) => one.name === measure)
      ? [{ kind: "measure" as const, name }]
      : [],
  );
}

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

/**
 * Dice cómo viene la hora de una columna de fecha en todos los lugares que la nombran: la columna es
 * del dataset, y declarada de dos maneras el modelo no se puede guardar.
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
    // La vigencia de una relación y la fecha de las tasas también declaran la columna.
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

/** Los tipos que se pueden igualar entre dos tablas. */
const family = (type: DatasetColumnType): string =>
  type === "integer" || type === "decimal" || type === "float" ? "number" : type;

export const isDateColumn = (column: DatasetColumn): boolean =>
  column.type === "date" || column.type === "datetime";

export const isNumberColumn = (column: DatasetColumn): boolean => family(column.type) === "number";

export interface RelationSuggestion {
  readonly from: string;
  readonly to: string;
  readonly column: string;
}

/**
 * Uniones que se podrían declarar: dos tablas con una columna del mismo nombre y tipo, donde en la
 * de llegada esa columna es su llave, o donde la de llegada es una lista (sin fecha) y la de salida
 * tiene fecha. Solo son sugerencias: ninguna se agrega sin que la persona la elija.
 */
export function suggestRelations(
  model: DataModel,
  columnsOf: (table: string) => readonly DatasetColumn[],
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

/** Dónde está un problema, según su ruta en el documento. */
export type ProblemSection =
  | "tables"
  | "relations"
  | "dimensions"
  | "hierarchies"
  | "measures"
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
