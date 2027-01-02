/**
 * What touching the map does to the model (ADR 0360). Each one returns the model as it is left: what
 * it filled in on its own is seen at once on the screen, and can be undone.
 */
import type { DatasetColumn } from "@mixto/core";
import { DATASET_COLUMN_LABEL_MAX_LENGTH } from "@mixto/core";
import type {
  DataModel,
  DataModelDateKind,
  DataModelMeasure,
  DataModelRelation,
  DataModelTable,
} from "@mixto/core/data-model";
import {
  askedNames,
  isDateColumn,
  isNumberColumn,
  nameFor,
  removeDimension,
  removeRelation,
  removeTable,
  type Use,
  usesOfDimension,
  usesOfTable,
} from "@/lib/model-editor/document";
import type { Aggregation } from "@/lib/model-editor/measure-form";
import type { EditorDataset } from "@/lib/page-editor/model";
import type { ModelMap } from "./graph";
import { relationNames } from "./questions";

type Column = EditorDataset["columns"][number];

/** What a model starts with: the zone and the week of its workspace. */
export interface ModelStart {
  readonly timezone: string;
  readonly weekStart: number;
  /** What the date all the tables share is called. */
  readonly dateLabel: string;
}

const short = (label: string): string => label.slice(0, DATASET_COLUMN_LABEL_MAX_LENGTH);
const nameOf = (column: Pick<Column, "name" | "label">): string => column.label ?? column.name;

/** Whether separating by it says something: a name, a yes or no, a date. */
const separates = (column: Column): boolean =>
  column.hidden !== true &&
  (column.type === "text" || column.type === "boolean" || isDateColumn(column));

/** The date all the tables share, from the first table that has one. */
export function withCommonDate(model: DataModel, start: ModelStart): DataModel {
  if (model.time !== undefined) return model;
  return {
    ...model,
    time: {
      label: start.dateLabel,
      dimension: nameFor(start.dateLabel, askedNames(model)),
      zone: start.timezone,
      weekStart: start.weekStart,
      yearStartMonth: 1,
    },
  };
}

const NONE: ReadonlySet<string> = new Set();
const both = (a: Iterable<string>, b: Iterable<string>): ReadonlySet<string> =>
  new Set([...a, ...b]);

/** The column serves to separate and to filter. */
export function withCut(
  model: DataModel,
  table: string,
  column: Pick<Column, "name" | "label" | "type">,
  kind: DataModelDateKind = "local",
  reserved: ReadonlySet<string> = NONE,
): DataModel {
  const label = short(nameOf(column));
  return {
    ...model,
    dimensions: {
      ...model.dimensions,
      [nameFor(label, both(askedNames(model), reserved))]: {
        label,
        table,
        column: column.name,
        ...(isDateColumn(column) ? { date: kind } : {}),
      },
    },
  };
}

/** The cuts made of a column. */
export const cutsOfColumn = (model: DataModel, table: string, column: string): string[] =>
  Object.entries(model.dimensions).flatMap(([name, one]) =>
    one.table === table && one.column === column ? [name] : [],
  );

/** What would be left pointing at nothing if the column stopped separating. */
export const usesOfCuts = (model: DataModel, table: string, column: string) =>
  cutsOfColumn(model, table, column).flatMap((name) => usesOfDimension(model, name));

/** The column no longer serves to separate. */
export const withoutCuts = (model: DataModel, table: string, column: string): DataModel =>
  cutsOfColumn(model, table, column).reduce(removeDimension, model);

/** The values of a column go by another one, in every cut made of it; `null`, by themselves. */
export function withOrder(
  model: DataModel,
  table: string,
  column: string,
  orderBy: string | null,
): DataModel {
  const dimensions = { ...model.dimensions };
  for (const name of cutsOfColumn(model, table, column)) {
    const cut = dimensions[name];
    if (cut === undefined) continue;
    const { orderBy: _before, ...rest } = cut;
    dimensions[name] = orderBy === null ? rest : { ...rest, orderBy };
  }
  return { ...model, dimensions };
}

/** The summaries of a column, or of the rows of its table. */
export const measuresOfColumn = (
  model: DataModel,
  table: string,
  column: string | null,
): string[] =>
  Object.entries(model.measures).flatMap(([name, { value, ...measure }]) => {
    if (value.kind === "formula" || !("table" in measure)) return [];
    if (value.agg === "count_rows") return column === null && measure.table === table ? [name] : [];
    const owner = ("columnTable" in value ? value.columnTable : undefined) ?? measure.table;
    return owner === table && value.column === column ? [name] : [];
  });

/** A table as it is put in a model. */
export type TableToPut = Pick<EditorDataset, "id" | "name" | "columns">;

/**
 * Puts a table in the model. What can be known of it goes in by itself: the only date it has is its
 * date, and what tells its rows apart by name serves to separate. What joins it to another table
 * (`joining`) does not: it is a code.
 */
export function withTable(
  model: DataModel,
  dataset: TableToPut,
  joining: ReadonlySet<string>,
  start: ModelStart,
  reserved: ReadonlySet<string> = NONE,
): { readonly model: DataModel; readonly table: string } {
  const name = nameFor(dataset.name, both(Object.keys(model.tables), reserved));
  const dates = dataset.columns.filter((column) => isDateColumn(column) && !column.hidden);
  const [date] = dates;
  const only = dates.length === 1 && date !== undefined ? date : null;
  const table: DataModelTable = {
    label: short(dataset.name),
    datasetId: dataset.id,
    kind: "rows",
    ...(only === null
      ? {}
      : { date: { column: only.name, kind: "local" as const, grain: "day" as const } }),
  };
  const placed: DataModel = { ...model, tables: { ...model.tables, [name]: table } };
  const dated = only === null ? placed : withCommonDate(placed, start);
  const cuts = dataset.columns.filter(
    (column) => separates(column) && column !== only && !joining.has(column.name),
  );
  return {
    model: cuts.reduce((left, column) => withCut(left, name, column, "local", reserved), dated),
    table: name,
  };
}

/** Whether one can already be reached from the other, through as many joins as it takes. */
export function areJoined(model: DataModel, a: string, b: string): boolean {
  const seen = new Set([a]);
  for (const table of seen) {
    for (const { from, to } of Object.values(model.relations)) {
      if (from === table) seen.add(to);
      if (to === table) seen.add(from);
    }
  }
  return seen.has(b);
}

const tableReading = (model: DataModel, datasetId: string): string | undefined =>
  Object.entries(model.tables).find(
    ([, one]) => one.datasetId.toLowerCase() === datasetId.toLowerCase(),
  )?.[0];

/** Two tables and the column of each one that says which rows go together (ADR 0391). */
export interface TwoTables {
  readonly own: { readonly dataset: TableToPut; readonly column: string };
  readonly other: { readonly dataset: TableToPut; readonly column: string };
  /** The one where each value is once: it is the one that is looked up. */
  readonly one: "own" | "other";
}

/**
 * Joins two tables in the model, putting in first the one that is not there. `null` if they already
 * are: a second way between them would give two figures for the same question.
 */
export function withTwoTables(
  model: DataModel,
  { own, other, one }: TwoTables,
  start: ModelStart,
  reserved: ReadonlySet<string> = NONE,
): DataModel | null {
  let placed = model;
  const put = ({ dataset, column }: TwoTables["own"]): string => {
    const there = tableReading(placed, dataset.id);
    if (there !== undefined) return there;
    const next = withTable(placed, dataset, new Set([column]), start, reserved);
    placed = next.model;
    return next.table;
  };
  const there = put(other);
  const mine = put(own);
  if (there === mine || areJoined(placed, there, mine)) return null;
  const sides = {
    own: { table: mine, column: own.column },
    other: { table: there, column: other.column },
  };
  const [from, to] = one === "own" ? [sides.other, sides.own] : [sides.own, sides.other];
  return withRelation(
    placed,
    {
      from: from.table,
      to: to.table,
      on: [{ from: from.column, to: to.column }],
      cardinality: "many_to_one",
      default: false,
    },
    reserved,
  ).model;
}

/**
 * What a table cannot leave behind: what is measured in it, or uses what separates by it. Its joins
 * and its cuts go with it.
 */
export function usesLeftBy(model: DataModel, table: string): Use[] {
  const uses = usesOfTable(model, table);
  const left = [
    ...uses.filter(({ kind }) => kind !== "relation" && kind !== "dimension"),
    ...uses.flatMap(({ kind, name }) => (kind === "dimension" ? usesOfDimension(model, name) : [])),
  ];
  return [...new Map(left.map((one) => [`${one.kind} ${one.name}`, one])).values()];
}

export const withoutTable = (model: DataModel, table: string): DataModel =>
  usesOfTable(model, table).reduce(
    (left, { kind, name }) =>
      kind === "relation"
        ? removeRelation(left, name)
        : kind === "dimension"
          ? removeDimension(left, name)
          : left,
    removeTable(model, table),
  );

/** Joins two tables, and says what the join is called. */
export function withRelation(
  model: DataModel,
  relation: DataModelRelation,
  reserved: ReadonlySet<string> = NONE,
): { readonly model: DataModel; readonly key: string } {
  const key = nameFor(`${relation.from}_${relation.to}`, both(relationNames(model), reserved));
  return { model: { ...model, relations: { ...model.relations, [key]: relation } }, key };
}

export const withMeasure = (
  model: DataModel,
  name: string,
  measure: DataModelMeasure,
): DataModel => ({ ...model, measures: { ...model.measures, [name]: measure } });

/** Puts a measure that adds up a column, or counts the rows of a table. */
export function withSummary(
  model: DataModel,
  {
    table,
    column,
    agg,
    label,
  }: {
    readonly table: string;
    readonly column: Pick<DatasetColumn, "name"> | null;
    readonly agg: Aggregation;
    readonly label: string;
  },
): { readonly model: DataModel; readonly name: string } {
  const name = nameFor(label, askedNames(model));
  const photo = model.tables[table]?.kind === "snapshot" ? { overTime: "last" as const } : {};
  const measure: DataModelMeasure = {
    label: short(label),
    table,
    value:
      agg === "count_rows" || column === null
        ? { kind: "aggregate", agg: "count_rows" }
        : { kind: "aggregate", agg, column: column.name },
    ...photo,
  };
  return { model: withMeasure(model, name, measure), name };
}

/** A measure the model could have, with nothing written yet. */
export interface Offer {
  readonly name: string;
  readonly table: string;
  readonly column: Pick<Column, "name" | "label" | "type" | "unit"> | null;
  readonly agg: Aggregation;
  readonly label: string;
}

/** The most that are offered at once: they are read with one glance. */
const OFFERS = 12;

/**
 * The whole numbers that more than one table has with the same name: what tables share is the code of
 * something, and not an amount of it.
 */
function sharedCodes(map: ModelMap): ReadonlySet<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const { dataset } of [...map.facts, ...map.lookups]) {
    for (const { name, type } of dataset?.columns ?? []) {
      if (type !== "integer") continue;
      if (seen.has(name)) shared.add(name);
      seen.add(name);
    }
  }
  return shared;
}

/** Of each list the first, then of each the second, and so on. */
const inTurns = <T>(lists: readonly (readonly T[])[]): T[] =>
  Array.from({ length: Math.max(0, ...lists.map((one) => one.length)) }, (_, at) =>
    lists.flatMap((one) => one.slice(at, at + 1)),
  ).flat();

/**
 * The first measures of a model: how many rows each table has, and what each column of numbers adds
 * up to. A column that joins tables is a number only by its type. Nothing says of a whole number
 * whether it is an amount or a code, so what has decimals goes first and what several tables share goes
 * last; and the tables take turns, for one with many columns not to leave the others out. `model`
 * brings them all, to ask for their figures before choosing any.
 */
export function offers(
  model: DataModel,
  map: ModelMap,
  labelOf: (agg: Aggregation, name: string) => string,
): { readonly model: DataModel; readonly offers: readonly Offer[] } {
  const codes = sharedCodes(map);
  const doubt = ({ name, type }: Column): number =>
    type !== "integer" ? 0 : codes.has(name) ? 2 : 1;
  const byTable = map.facts.map(({ name, title, dataset, used, unused, rowOf }) => {
    const free = new Set(
      [...used, ...unused].flatMap((one) =>
        one.joins || one.missing || one.hidden || rowOf.includes(one.label) ? [] : [one.name],
      ),
    );
    const numbers = (dataset?.columns ?? [])
      // What the table says is for separating (a year, a code) is not added up.
      .filter(
        (column) => isNumberColumn(column) && free.has(column.name) && column.role !== "dimension",
      )
      .sort((a, b) => doubt(a) - doubt(b));
    return [
      [
        {
          table: name,
          column: null,
          agg: "count_rows" as const,
          label: labelOf("count_rows", title),
        },
      ],
      ...numbers.map((column) =>
        (["sum", "avg"] as const).map((agg) => ({
          table: name,
          column,
          agg,
          label: labelOf(agg, nameOf(column)),
        })),
      ),
    ];
  });
  return inTurns(byTable)
    .flat()
    .slice(0, OFFERS)
    .reduce<{ model: DataModel; offers: Offer[] }>(
      (left, one) => {
        const { model: next, name } = withSummary(left.model, one);
        return { model: next, offers: [...left.offers, { ...one, name }] };
      },
      { model, offers: [] },
    );
}

// ── Undoing ────────────────────────────────────────────────────────────────────────────

/** The model being changed and what it was before. */
export interface Edited {
  readonly now: DataModel;
  readonly before: readonly DataModel[];
  readonly after: readonly DataModel[];
  /** What was being typed in, and when: the letters of a name are undone together. */
  readonly typing: { readonly about: string; readonly at: number } | null;
}

const STEPS = 100;
const TYPING_MS = 1500;

export const startEditing = (model: DataModel): Edited => ({
  now: model,
  before: [],
  after: [],
  typing: null,
});

export function changed(edited: Edited, next: DataModel, about: string | null, at: number): Edited {
  if (next === edited.now) return edited;
  const { typing } = edited;
  const same = about !== null && typing?.about === about && at - typing.at < TYPING_MS;
  return {
    now: next,
    before: same ? edited.before : [...edited.before, edited.now].slice(-STEPS),
    after: [],
    typing: about === null ? null : { about, at },
  };
}

export function undone(edited: Edited): Edited {
  const last = edited.before.at(-1);
  if (last === undefined) return edited;
  return {
    now: last,
    before: edited.before.slice(0, -1),
    after: [edited.now, ...edited.after],
    typing: null,
  };
}

export function redone(edited: Edited): Edited {
  const [next, ...after] = edited.after;
  if (next === undefined) return edited;
  return { now: next, before: [...edited.before, edited.now], after, typing: null };
}
