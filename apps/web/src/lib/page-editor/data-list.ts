/**
 * What the list of data beside the page shows (ADR 0388): the measures of a model and, table by
 * table, each of its columns. Everything the table brings is there and can be put in a chart, also what
 * the model does not declare (ADR 0368); what is kept from everyone says so instead of being missing.
 */
import type { DatasetColumnType } from "@mixto/core";
import { plainText } from "@/lib/plain-text";
import { fieldsOf } from "./edit-widget";
import type {
  EditorDataset,
  EditorModel,
  EditorModelField,
  EditorSource,
  EditorWidgetType,
} from "./model";
import { goTogether, isJoin } from "./own-columns";
import { type DataSource, type Datum, isUseOf, roleOf } from "./place-field";

/** What is said of a column beside its name: it joins two tables, or it is kept from everyone. */
export type RowNote = "joins" | "hidden";

export interface DataRow {
  readonly key: string;
  readonly label: string;
  /** The column it comes from, as its table calls it; `null` in a measure. */
  readonly column: string | null;
  readonly type: DatasetColumnType;
  readonly role: "measure" | "dimension";
  readonly unit: string | null;
  readonly note: RowNote | null;
  /** It is calculated in each row with a formula (ADR 0520). */
  readonly calculated?: boolean;
  /** What is put in a chart on touching it; `null` if there is nothing to put. */
  readonly datum: Datum | null;
  /** The measures of the model that already calculate it. */
  readonly measures?: readonly DataRow[];
  /** It is how many rows its table has: whoever draws it names it. */
  readonly counts?: boolean;
}

export interface DataGroup {
  readonly key: string;
  /** The measures of a model, its sets, or a table with its columns. */
  readonly kind: "measures" | "sets" | "table";
  /** `null` in the measures and the sets: whoever draws it names them. */
  readonly label: string | null;
  readonly description: string | null;
  /** The dataset its rows are; `null` in the measures or if the person does not see it. */
  readonly datasetId: string | null;
  /** The table by its name in the model. */
  readonly table: string | null;
  readonly source: EditorSource | null;
  readonly rows: readonly DataRow[];
}

const columnRow = (
  dataset: EditorDataset,
  column: EditorDataset["columns"][number],
  key: string,
): DataRow => {
  const datum: Datum = { kind: "column", dataset, column };
  return {
    key,
    label: column.label ?? column.name,
    column: column.name,
    type: column.type,
    role: roleOf(datum),
    unit: column.unit ?? null,
    note: column.hidden === true ? "hidden" : null,
    ...(column.calculated === true ? { calculated: true } : {}),
    datum: column.hidden === true ? null : datum,
  };
};

/** A table read on its own, without a model. */
export function datasetGroup(dataset: EditorDataset): DataGroup {
  return {
    key: `d:${dataset.id}`,
    kind: "table",
    label: dataset.name,
    description: null,
    datasetId: dataset.id,
    table: null,
    source: dataset.source ?? null,
    rows: dataset.columns.map((column) =>
      columnRow(dataset, column, `d:${dataset.id}:${column.name}`),
    ),
  };
}

/**
 * The measures of a model and its tables, in the order the model declares them. `counts`: with how
 * many rows each one has, for whoever draws with it.
 */
export function modelGroups(
  model: EditorModel,
  datasets: ReadonlyMap<string, EditorDataset>,
  { counts = false }: { readonly counts?: boolean } = {},
): readonly DataGroup[] {
  const at = (table: string, column: string) => JSON.stringify([table, column]);
  const byColumn = new Map<string, EditorModelField[]>();
  for (const field of model.fields) {
    if (field.role !== "dimension") continue;
    for (const { table, column } of field.columns ?? []) {
      byColumn.set(at(table, column), [...(byColumn.get(at(table, column)) ?? []), field]);
    }
  }
  const fieldRow = (field: EditorModelField, key: string, column: string | null): DataRow => ({
    key,
    label: field.label,
    column,
    type: field.type,
    role: field.role,
    unit: field.unit ?? null,
    note: field.hidden === true ? "hidden" : null,
    datum: field.hidden === true ? null : { kind: "model", model, field },
  });
  const measures: DataGroup = {
    key: "measures",
    kind: "measures",
    label: null,
    description: null,
    datasetId: null,
    table: null,
    source: null,
    rows: model.fields
      .filter((field) => field.role === "measure")
      .map((field) => fieldRow(field, `m:${field.name}`, null)),
  };
  const tables = (model.tables ?? []).map((table): DataGroup => {
    const dataset = datasets.get(table.datasetId);
    const label = table.label ?? dataset?.name ?? table.name;
    const from = { ...table, label, ...(dataset ? { columns: dataset.columns } : {}) };
    const columns = (dataset?.columns ?? []).flatMap((column): DataRow[] => {
      const key = `t:${table.name}:${column.name}`;
      const own = byColumn.get(at(table.name, column.name)) ?? [];
      if (own.length > 0) {
        return own.map((field) => ({
          ...fieldRow(field, `${key}:${field.name}`, column.name),
          ...(column.calculated === true ? { calculated: true } : {}),
        }));
      }
      const datum: Datum = { kind: "loose", model, table: from, column };
      const hidden = column.hidden === true;
      const adding = measures.rows.filter(
        ({ datum: one }) =>
          one?.kind === "model" &&
          one.field.columns?.some((c) => c.table === table.name && c.column === column.name),
      );
      return [
        {
          key,
          label: column.label ?? column.name,
          column: column.name,
          type: column.type,
          role: roleOf(datum),
          unit: column.unit ?? null,
          note: hidden ? "hidden" : isJoin(model, datum) ? "joins" : null,
          ...(column.calculated === true ? { calculated: true } : {}),
          datum: hidden ? null : datum,
          ...(hidden || adding.length === 0 ? {} : { measures: adding }),
        },
      ];
    });
    const count: DataRow = {
      key: `t:${table.name}`,
      label,
      column: null,
      type: "integer",
      role: "measure",
      unit: null,
      note: null,
      datum: { kind: "loose", model, table: from, column: null },
      counts: true,
    };
    const rows = counts && columns.length > 0 ? [count, ...columns] : columns;
    return {
      key: `t:${table.name}`,
      kind: "table",
      label,
      description: table.description,
      datasetId: dataset?.id ?? null,
      table: table.name,
      source: dataset?.source ?? null,
      rows,
    };
  });
  return [measures, ...tables];
}

/** The slots of a widget by the column or the field they show. */
export type UsedFields = ReadonlyMap<string, readonly string[]>;

export function usedFields(
  type: EditorWidgetType | null,
  widget: Parameters<typeof fieldsOf>[0],
): UsedFields {
  const out = new Map<string, string[]>();
  for (const { name } of type?.data?.slots ?? []) {
    for (const field of fieldsOf(widget, name)) {
      const key = field.kind === "column" ? field.column : field.name;
      const slots = out.get(key) ?? [];
      if (!slots.includes(name)) out.set(key, [...slots, name]);
    }
  }
  return out;
}

/**
 * The slots where a row of a group is shown. The common date is one for every table: it is only
 * marked in the tables of the measures that are shown.
 */
export function slotsUsing(
  group: DataGroup,
  row: DataRow,
  used: UsedFields,
  source: DataSource | null,
): readonly string[] {
  const { datum } = row;
  if (datum === null || source === null) return [];
  if (datum.kind === "column") {
    if (source.kind !== "dataset" || source.dataset.id !== datum.dataset.id) return [];
    return used.get(datum.column.name) ?? [];
  }
  if (source.kind !== "model" || source.model.id !== datum.model.id) return [];
  const uses = source.model.fields.filter((one) => used.has(one.name) && isUseOf(one, datum));
  const slots = [...new Set(uses.flatMap((one) => used.get(one.name) ?? []))];
  const common = datum.kind === "model" && (datum.field.columns ?? []).length > 1;
  if (slots.length === 0 || !common || datum.field.role === "measure") return slots;
  const read = readTables(source.model, used);
  return read.size === 0 || (group.table !== null && read.has(group.table)) ? slots : [];
}

/** The tables the measures that are shown add up. */
function readTables(model: EditorModel, used: UsedFields): ReadonlySet<string> {
  return new Set(
    model.fields.flatMap((field) =>
      field.role === "measure" && used.has(field.name)
        ? (field.tables ?? (field.columns ?? []).map((one) => one.table))
        : [],
    ),
  );
}

/**
 * The first thing the widget shows that does not go together with that field: a measure that nothing
 * joins with that table, or the other way around. `null` if it goes with everything.
 */
export function separatedFrom(
  field: EditorModelField,
  model: EditorModel,
  used: UsedFields,
): EditorModelField | null {
  return model.fields.find((one) => used.has(one.name) && !goTogether(model, one, field)) ?? null;
}

/** The groups with only what matches: a row by its name or its column, or a whole table by its. */
export function searchGroups(groups: readonly DataGroup[], text: string): readonly DataGroup[] {
  const wanted = plainText(text).trim();
  if (wanted === "") return groups;
  const matches = (name: string | null) => name !== null && plainText(name).includes(wanted);
  return groups.flatMap((group) => {
    if (matches(group.label)) return [group];
    const rows = group.rows.filter((row) => matches(row.label) || matches(row.column));
    return rows.length > 0 ? [{ ...group, rows }] : [];
  });
}

/** With more rows than these, only the tables in use start open. */
const ROWS_OPEN = 40;

/**
 * The groups that start open: all if they fit in sight, and if not, those that are in use; with no
 * widget chosen, the tables the page reads.
 */
export function openAtStart(
  groups: readonly DataGroup[],
  used: UsedFields,
  source: DataSource | null,
  read: ReadonlySet<string> = new Set(),
): ReadonlySet<string> {
  const tables = groups.filter((group) => group.kind === "table");
  const rows = tables.reduce((sum, group) => sum + group.rows.length, 0);
  const inUse = tables.filter(
    (group) =>
      rows <= ROWS_OPEN ||
      (source === null && group.table === null && read.has(group.datasetId ?? "")) ||
      group.rows.some((row) => slotsUsing(group, row, used, source).length > 0),
  );
  const open = inUse.length > 0 ? inUse : tables.slice(0, 1);
  return new Set(["measures", ...open.map((group) => group.key)]);
}
