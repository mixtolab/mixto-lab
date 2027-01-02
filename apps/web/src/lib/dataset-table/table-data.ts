/**
 * The table being worked on, among the rest of the data (ADR 0359): what the list at the left shows
 * and what each column of its rows is.
 */
import type { DatasetColumn } from "@mixto/core";
import { measuredColumns, type RunColumnDto } from "@/lib/dataset-api";
import type { EditorDataset, EditorModel, EditorSource } from "@/lib/page-editor/model";

/**
 * The tables the person can use, with the open one as its draft says it. The list brings what is
 * published; the open one may be ahead of that, or not be published yet.
 */
export function withOpenTable(
  datasets: readonly EditorDataset[],
  open: {
    readonly id: string;
    readonly name: string;
    readonly columns: readonly DatasetColumn[];
    readonly source: EditorSource | null;
  },
): readonly EditorDataset[] {
  const known = datasets.find((one) => one.id === open.id);
  const kept = new Set(known?.columns.filter((one) => one.hidden).map((one) => one.name));
  const own: EditorDataset = {
    id: open.id,
    name: open.name,
    source: known?.source ?? open.source,
    parameters: known?.parameters ?? [],
    columns: open.columns.map((column) => ({
      ...column,
      ...(column.formula === undefined ? {} : { calculated: true }),
      ...(kept.has(column.name) ? { hidden: true } : {}),
    })),
  };
  return known === undefined
    ? [own, ...datasets]
    : datasets.map((one) => (one.id === open.id ? own : one));
}

/** The first model that uses a table: whoever opens it comes from there or goes to it. */
export const modelOf = (models: readonly EditorModel[], datasetId: string): EditorModel | null =>
  models.find((model) => model.tables?.some((table) => table.datasetId === datasetId)) ?? null;

/**
 * The columns of the rows that are seen, each with what the draft says of it. They are those of the
 * result: the draft may not have been read yet with today's query.
 */
export function shownColumns(
  result: readonly RunColumnDto[] | null,
  drafted: readonly DatasetColumn[],
): readonly DatasetColumn[] {
  if (result === null) return drafted;
  const columns = measuredColumns(result, drafted)?.columns ?? drafted;
  // A calculated one that could not be worked out does not come with the rows: each one goes by its place.
  const came = new Set(result.flatMap((one) => (one.calculated === true ? [one.name] : [])));
  return columns.filter(({ name, formula }) => formula === undefined || came.has(name));
}

/** The columns of the draft with one more at the end, where the calculated ones go. */
export function withAddedColumn(
  drafted: readonly DatasetColumn[],
  shown: readonly DatasetColumn[],
  added: DatasetColumn,
): DatasetColumn[] {
  const known = new Set(drafted.map(({ name }) => name));
  // The draft may not know yet the columns its query brings.
  const from = shown.every(({ name }) => known.has(name)) ? drafted : shown;
  return [...from, added];
}

/** The columns of the draft with those that were taken out back in their places. */
export function withColumnsBack(
  drafted: readonly DatasetColumn[],
  removed: readonly (readonly [number, DatasetColumn])[],
): DatasetColumn[] {
  const out = [...drafted];
  for (const [at, column] of removed) {
    if (!out.some(({ name }) => name === column.name)) out.splice(at, 0, column);
  }
  return out;
}

/** The columns of the draft after changing one of those that are seen. */
export function changedColumns(
  drafted: readonly DatasetColumn[],
  shown: readonly DatasetColumn[],
  next: DatasetColumn,
): DatasetColumn[] {
  const from = drafted.some((one) => one.name === next.name) ? drafted : shown;
  return from.map((one) => (one.name === next.name ? next : one));
}
