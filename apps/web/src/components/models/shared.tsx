"use client";

import type { DatasetColumn } from "@mixto/core";
import type { DataModel } from "@mixto/core/data-model";
import type { Use } from "@/lib/model-editor/document";
import type { ModelDataset } from "@/lib/model-editor/types";

/** What each form of the model receives: the model being built and how to change it. */
export interface PartProps {
  model: DataModel;
  datasets: readonly ModelDataset[];
  /** `about`: what is being typed, so that its letters are undone together. */
  onChange: (next: DataModel, about?: string) => void;
}

/** What a piece is called for the person. */
/**
 * Pieces of the model in the order of their titles. A document that was saved brings them in the order of
 * the database, which is that of the length of their inner names: nobody finds anything in it.
 */
export function inOrder<T>(
  pieces: readonly T[],
  titleIn: (piece: T) => string,
  locale: string,
): readonly T[] {
  const order = new Intl.Collator(locale, { numeric: true });
  return pieces.toSorted((a, b) => order.compare(titleIn(a), titleIn(b)));
}

export const titleOf = (name: string, piece: { label?: string | undefined } | undefined): string =>
  piece?.label ?? name;

export function datasetOf(
  datasets: readonly ModelDataset[],
  model: DataModel,
  table: string,
): ModelDataset | undefined {
  const id = model.tables[table]?.datasetId;
  return datasets.find((one) => one.id === id);
}

/** What a table is called: as the model says or, without saying it, like its dataset. */
export const tableTitle = (
  datasets: readonly ModelDataset[],
  model: DataModel,
  table: string,
): string => model.tables[table]?.label ?? datasetOf(datasets, model, table)?.name ?? table;

/** Where a figure goes: while it is not known it says so, instead of saying there is none. */
export const figureOr = (figure: string | null | undefined, reading: boolean): string =>
  figure ?? (reading ? "…" : "–");

/** What a column is called: its title, or its name if it has none. */
export const columnName = (column: Pick<DatasetColumn, "name" | "label">): string =>
  column.label ?? column.name;

/** The names, for the person, of what uses a piece one wants to remove. */
export function titlesOf(
  model: DataModel,
  uses: readonly Use[],
  datasets: readonly ModelDataset[] = [],
): string {
  const table = (name: string) => tableTitle(datasets, model, name);
  const titles = uses.map(({ kind, name }) => {
    if (kind === "relation") {
      const relation = model.relations[name];
      return relation ? `${table(relation.from)} → ${table(relation.to)}` : name;
    }
    if (kind === "dimension") return titleOf(name, model.dimensions[name]);
    if (kind === "measure") return titleOf(name, model.measures[name]);
    if (kind === "set") return titleOf(name, model.sets?.[name]);
    if (kind === "hierarchy") return titleOf(name, model.hierarchies[name]);
    return table(name);
  });
  return titles.join(", ");
}
