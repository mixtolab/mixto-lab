/**
 * What of a published model stopped working because its datasets changed (ADR 0358): which metrics,
 * cuts and relationships, each with the column it no longer finds. The engine leaves out the same
 * pieces on answering; here it is known before asking, and without asking.
 */
import {
  checkDataModelDatasets,
  type DataModel,
  type DataModelStep,
  dataModelColumnTable,
  dataModelPaths,
} from "./data-model";
import { type OwnColumns, withOwnColumns } from "./data-model-columns";
import { isFormulaMeasure, measureSets } from "./data-model-formulas";
import type { DataModelQuestion } from "./data-model-question";
import type { DatasetDefinition } from "./datasets";
import { namesIn } from "./formula/names";

/** The column that is missing, or `null` if what fails is something else (its type, its dataset). */
export type LostColumn = string | null;

/** By their name in the model. */
export interface DataModelLosses {
  readonly measures: ReadonlyMap<string, LostColumn>;
  readonly dimensions: ReadonlyMap<string, LostColumn>;
  readonly relations: ReadonlyMap<string, LostColumn>;
  readonly sets: ReadonlyMap<string, LostColumn>;
  /** The levels of the calendar of the model; the usual ones do not go through it. */
  readonly calendar: { readonly column: LostColumn } | null;
}

const own = <T>(map: Readonly<Record<string, T>>, name: string): T | undefined =>
  Object.hasOwn(map, name) ? map[name] : undefined;

export function dataModelLosses(
  model: DataModel,
  datasets: ReadonlyMap<string, DatasetDefinition>,
  workspaceCurrency: string | null = null,
): DataModelLosses {
  const tables = new Map<string, LostColumn>();
  const measures = new Map<string, LostColumn>();
  const dimensions = new Map<string, LostColumn>();
  const relations = new Map<string, LostColumn>();
  let calendar: DataModelLosses["calendar"] = null;
  // A column that is missing says more than what it drags along: it stays with the first one.
  const lose = (into: Map<string, LostColumn>, name: string, column: LostColumn) => {
    if ((into.get(name) ?? null) === null) into.set(name, column);
  };
  for (const { path, reason, params } of checkDataModelDatasets(model, datasets, workspaceCurrency)
    .problems) {
    const column =
      reason === "unknown_column" && typeof params.column === "string" ? params.column : null;
    // The names of a model carry nothing that JSON Pointer escapes.
    const [, section, name = "", part] = path.split("/");
    // Without the column a cut goes by, it goes by its own values: no figure is lost.
    if (section === "dimensions" && part === "orderBy") continue;
    if (section === "tables") lose(tables, name, column);
    else if (section === "measures") lose(measures, name, column);
    else if (section === "dimensions") lose(dimensions, name, column);
    else if (section === "relations") lose(relations, name, column);
    else if (section === "time") calendar ??= { column };
  }

  // Of a table that no longer fits its dataset, nothing is delivered.
  for (const [name, dimension] of Object.entries(model.dimensions)) {
    const table = tables.get(dimension.table);
    if (table !== undefined) lose(dimensions, name, table);
  }
  for (const [name, measure] of Object.entries(model.measures)) {
    for (const table of ownTables(measure)) {
      const lost = tables.get(table);
      if (lost !== undefined) lose(measures, name, lost);
    }
  }
  // A formula falls with any of the metrics it uses, also through another formula. The document
  // admits no cycles, so each round reaches one step further and it ends.
  for (let before = -1; before !== measures.size; ) {
    before = measures.size;
    for (const [name, measure] of Object.entries(model.measures)) {
      if (!isFormulaMeasure(measure)) continue;
      for (const used of namesIn(measure.value.formula).measures) {
        const lost = measures.get(used.name);
        if (lost !== undefined) lose(measures, name, lost);
      }
    }
  }
  // Without what a set is made of, it is not known which rows are in it.
  const sets = new Map<string, LostColumn>();
  for (const [name, { dimension, has }] of Object.entries(model.sets ?? {})) {
    for (const lost of [measures.get(has), dimensions.get(dimension)]) {
      if (lost !== undefined) lose(sets, name, lost);
    }
  }
  for (const name of sets.size === 0 ? [] : Object.keys(model.measures)) {
    for (const set of measureSets(model, name)) {
      const lost = sets.get(set);
      if (lost !== undefined) lose(measures, name, lost);
    }
  }
  return { measures, dimensions, relations, calendar, sets };
}

/** Those of the columns a question brings (ADR 0368), together with those of its model. */
export function withOwnLosses(
  model: DataModel,
  losses: DataModelLosses,
  columns: OwnColumns | undefined,
  datasets: ReadonlyMap<string, DatasetDefinition>,
  workspaceCurrency: string | null = null,
): DataModelLosses {
  const names = Object.keys(columns ?? {});
  if (names.length === 0) return losses;
  const only = <T>(all: Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries(Object.entries(all).filter(([name]) => names.includes(name)));
  const wider = withOwnColumns(model, columns);
  if (names.some((name) => columns?.[name]?.kind === "formula")) {
    // A formula also falls with what it uses of the model: it is looked at whole.
    return dataModelLosses(wider, datasets, workspaceCurrency);
  }
  // What the model declares was already looked at: here only what the question adds.
  const found = dataModelLosses(
    { ...wider, measures: only(wider.measures), dimensions: only(wider.dimensions) },
    datasets,
  );
  return {
    ...losses,
    measures: new Map([...losses.measures, ...found.measures]),
    dimensions: new Map([...losses.dimensions, ...found.dimensions]),
  };
}

/** The tables a measure names by itself. */
function ownTables(measure: DataModel["measures"][string]): string[] {
  if (!isFormulaMeasure(measure)) return [measure.table, dataModelColumnTable(measure)];
  const { columns, tables } = namesIn(measure.value.formula);
  return [
    ...columns.flatMap((one) => (one.table === undefined ? [] : [one.table])),
    ...tables.map((one) => one.name),
  ];
}

/** Those of a measure and of the ones it uses. */
function tablesOf(model: DataModel, name: string, seen = new Set<string>()): Set<string> {
  const measure = own(model.measures, name);
  if (measure === undefined || seen.has(name)) return new Set();
  seen.add(name);
  const all = new Set(ownTables(measure));
  if (isFormulaMeasure(measure)) {
    for (const used of namesIn(measure.value.formula).measures) {
      for (const table of tablesOf(model, used.name, seen)) all.add(table);
    }
  }
  return all;
}

/** A piece of the model a question asks for and that is not delivered. */
export interface LostPiece {
  /** What the person knows it by. */
  readonly label: string;
  readonly column: LostColumn;
}

/**
 * What a question asks for of what was lost. A cut also falls with the relationship it is reached
 * through: its name says nothing of it, so it is looked for from the tables of what is measured.
 */
export function lostInQuestion(
  model: DataModel,
  losses: DataModelLosses,
  question: Pick<DataModelQuestion, "measures" | "by" | "relations"> & {
    readonly sets?: readonly string[] | undefined;
    readonly filters: readonly { readonly field: string }[];
  },
): LostPiece[] {
  const found = new Map<string, LostPiece>();
  const add = (name: string, label: string | undefined, column: LostColumn) => {
    if (!found.has(name)) found.set(name, { label: label ?? name, column });
  };
  for (const name of question.measures) {
    const lost = losses.measures.get(name);
    if (lost !== undefined) add(name, own(model.measures, name)?.label, lost);
  }
  const cuts = [
    ...question.by.map((one) => one.dimension),
    ...question.filters.map((one) => one.field),
  ];
  for (const name of cuts) {
    const lost = losses.dimensions.get(name);
    if (lost !== undefined) add(name, own(model.dimensions, name)?.label, lost);
  }
  for (const name of question.sets ?? []) {
    const lost = losses.sets.get(name);
    if (lost !== undefined) add(name, own(model.sets ?? {}, name)?.label, lost);
  }
  const { time } = model;
  if (time !== undefined && losses.calendar !== null) {
    const levels = new Set((time.calendar?.levels ?? []).map((level) => level.name));
    if (
      question.by.some(
        ({ dimension, level }) => dimension === time.dimension && levels.has(level ?? ""),
      )
    ) {
      add(time.dimension, time.label, losses.calendar.column);
    }
  }
  if (losses.relations.size === 0) return [...found.values()];

  const path = dataModelPaths(model);
  const requested = question.relations.map((name) => ({
    lost: losses.relations.get(name),
    relation: own(model.relations, name),
  }));
  // One asked for by name takes the place of the usual one in its stretch.
  const replaced = (step: DataModelStep) =>
    requested.some(({ relation }) => relation?.from === step.from && relation.to === step.to);
  const asked = requested.find((one) => one.lost !== undefined)?.lost;
  for (const name of cuts) {
    const dimension = own(model.dimensions, name);
    if (dimension === undefined) continue;
    for (const measure of question.measures) {
      for (const from of tablesOf(model, measure)) {
        const route = path(from, dimension.table);
        if (from === dimension.table) continue;
        const usual = route.kind === "one" ? route.steps.filter((step) => !replaced(step)) : [];
        const lost =
          asked ??
          usual.map((step) => losses.relations.get(step.relation)).find((one) => one !== undefined);
        if (lost !== undefined) add(name, dimension.label, lost);
      }
    }
  }
  return [...found.values()];
}
