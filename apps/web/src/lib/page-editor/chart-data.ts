/**
 * What each chart of a page reads (ADR 0371): the measures of its model and, on its own, the columns
 * it separates by, filters or adds up. It is what is needed to say where a figure comes from.
 */
import type { MapEnd } from "@/lib/model-map/graph";
import { fieldsOf } from "./edit-widget";
import type {
  DocumentObject,
  EditorDataset,
  EditorModel,
  EditorModelField,
  EditorWidgetType,
} from "./model";
import { type DataSource, sourceOf } from "./place-field";

type Dict = Readonly<Record<string, unknown>>;
const record = (value: unknown): Dict =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Dict) : {};
const list = (value: unknown): readonly Dict[] => (Array.isArray(value) ? value.map(record) : []);

export interface ChartData {
  readonly id: string;
  readonly widget: Dict;
  /** `null`: its type is not installed. */
  readonly type: EditorWidgetType | null;
  readonly source: DataSource;
  /** The measures its model declares. */
  readonly measures: readonly string[];
  readonly reads: readonly MapEnd[];
}

/** A table read on its own is called by its dataset. */
export const looseTable = (datasetId: string): string => datasetId.toLowerCase();

function modelReads(widget: Dict, model: EditorModel): Pick<ChartData, "measures" | "reads"> {
  const { measures, by, filters } = record(widget.modelData);
  const names = [
    ...(Array.isArray(measures) ? measures : []),
    ...list(by).map((one) => one.dimension),
    ...list(filters).map((one) => one.field),
  ];
  const fields = [...new Set(names)].flatMap(
    (name) => model.fields.find((one) => one.name === name) ?? [],
  );
  const declared = fields.filter((one) => one.role === "measure" && one.own === undefined);
  // The common date is that of every table: here, only of those of what is measured.
  const measured = new Set(
    fields.flatMap((one) =>
      one.role === "measure" ? (one.tables ?? (one.columns ?? []).map(({ table }) => table)) : [],
    ),
  );
  const readsOf = (field: EditorModelField): readonly MapEnd[] => {
    if (field.own?.kind === "rows") return [{ table: field.own.table, column: null }];
    const columns = field.columns ?? [];
    const own = columns.filter(({ table }) => measured.has(table));
    return columns.length > 1 && own.length > 0 ? own : columns;
  };
  return {
    measures: declared.map((one) => one.name),
    reads: fields.filter((one) => !declared.includes(one)).flatMap(readsOf),
  };
}

function tableReads(
  widget: Dict,
  type: EditorWidgetType | null,
  dataset: EditorDataset,
): readonly MapEnd[] {
  const { shape, slots } = record(widget.data);
  const { groupBy, measures, filters } = record(shape);
  const shown = [...new Set([...Object.keys(record(slots)), ...slotNames(type)])].flatMap((slot) =>
    fieldsOf(widget, slot).flatMap((field) => (field.kind === "column" ? [field.column] : [])),
  );
  const names = new Set<unknown>([
    ...shown,
    ...(Array.isArray(groupBy) ? groupBy : []),
    ...list(measures).map((one) => one.field),
    ...list(filters).map((one) => one.field),
  ]);
  const table = looseTable(dataset.id);
  const columns = dataset.columns.filter((one) => names.has(one.name));
  // Of what only counts its rows, the table.
  return columns.length === 0
    ? [{ table, column: null }]
    : columns.map((one) => ({ table, column: one.name }));
}

const slotNames = (type: EditorWidgetType | null) =>
  (type?.data?.slots ?? []).map((slot) => slot.name);

/** The charts of the page that read something the person can use, in the order of the page. */
export function chartsData(
  document: DocumentObject | null,
  types: readonly EditorWidgetType[],
  sources: { readonly datasets: readonly EditorDataset[]; readonly models: readonly EditorModel[] },
): readonly ChartData[] {
  const widgets = Array.isArray(document?.widgets) ? document.widgets.map(record) : [];
  return widgets.flatMap((widget): ChartData[] => {
    const source = sourceOf(document, widget, sources);
    if (source === null || typeof widget.id !== "string") return [];
    const type = types.find((one) => one.type === widget.type) ?? null;
    return [
      {
        id: widget.id,
        widget,
        type,
        source,
        ...(source.kind === "model"
          ? modelReads(widget, source.model)
          : { measures: [], reads: tableReads(widget, type, source.dataset) }),
      },
    ];
  });
}
