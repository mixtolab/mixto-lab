/**
 * The schema of a dataset's result (F1 task 14, ADR 0038): how the columns the engine measures are
 * stored, how the settings of whoever edits them are preserved when measuring again, and how it is
 * detected that the source changed a column.
 *
 * Everything is pure: no database or network. The editor uses it (when measuring a draft) and so
 * does the server (when running the published version).
 */
import { z } from "zod";
import {
  DATASET_COLUMN_NAME_MAX_LENGTH,
  DATASET_COLUMN_TYPES,
  DATASET_MAX_COLUMNS,
  type DatasetColumn,
  defaultColumnRole,
  formatFitsType,
  isNumberFormat,
  plainColumn,
} from "./datasets";
import { defineDocument } from "./documents";

// ── Normalizing what the source delivers ───────────────────────────────────────────────

/** A column as the engine delivers it: the name may come empty, long or repeated. */
export interface MeasuredColumn {
  name: string;
  type: DatasetColumn["type"];
}

/** Why a column's name was changed when saving it. */
export type ColumnNameAdjustment = "empty" | "too_long";

export interface NormalizedColumns {
  columns: DatasetColumn[];
  /** The columns whose name was changed, by position (from 0). */
  adjusted: { position: number; reason: ColumnNameAdjustment }[];
}

/** The prefix of the name given to a column that the source did not name. */
export const UNNAMED_COLUMN_PREFIX = "column_";

/** Cuts to `max` units without splitting a surrogate pair (an emoji, for example) in half. */
function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  const splitsPair = last >= 0xd800 && last <= 0xdbff;
  return text.slice(0, splitsPair ? max - 1 : max);
}

/** Why a name is not stored as the source gave it, or `null` if it is. */
function columnNameAdjustment(name: string): ColumnNameAdjustment | null {
  if (name.trim() === "") return "empty";
  return name.length > DATASET_COLUMN_NAME_MAX_LENGTH ? "too_long" : null;
}

/**
 * The name under which a dataset stores the column that the source delivers as `name` at
 * `position` (from 0). It is the name an access policy knows it by (ADR 0349).
 */
export function storedColumnName(name: string, position: number): string {
  const reason = columnNameAdjustment(name);
  if (reason === "empty") return `${UNNAMED_COLUMN_PREFIX}${position + 1}`;
  return reason === "too_long" ? cutText(name, DATASET_COLUMN_NAME_MAX_LENGTH) : name;
}

/** `isPositionalColumnName` as a pattern, for the database to ask the same. */
export const POSITIONAL_COLUMN_PATTERN = `^${UNNAMED_COLUMN_PREFIX}[1-9][0-9]*$`;
const POSITIONAL_NAME = new RegExp(POSITIONAL_COLUMN_PATTERN);

/**
 * Does this name say a place and not a column? The dataset gives it to a column without a name, and
 * the files and spreadsheets without a header row do too. If the query or the source changes,
 * another column may take the place (ADR 0349).
 */
export const isPositionalColumnName = (name: string): boolean => POSITIONAL_NAME.test(name);

/**
 * Leaves the columns of a result the way they are stored. Rules (ADR 0038):
 * - An empty name, or one of only spaces, becomes `column_<position>` (the position counts from 1).
 *   Rows go by position, so the column is still the same as long as it does not change place.
 * - A name of more than 300 characters is cut at 300. Two long names that start the same are left
 *   repeated, and are told apart by their place, like two columns with the same name.
 * - The other names are stored as the source gave them, without trimming spaces or changing
 *   capitals: the name is the identity of the column when reporting a change.
 * - More than `DATASET_MAX_COLUMNS` columns are not stored: it returns `null`.
 */
export function normalizeResultColumns(
  measured: readonly MeasuredColumn[],
): NormalizedColumns | null {
  if (measured.length > DATASET_MAX_COLUMNS) return null;
  const adjusted: NormalizedColumns["adjusted"] = [];
  const columns = measured.map((column, position) => {
    const reason = columnNameAdjustment(column.name);
    if (reason !== null) adjusted.push({ position, reason });
    return plainColumn(storedColumnName(column.name, position), column.type);
  });
  return { columns, adjusted };
}

/**
 * Key of a column: its name and how many times it has already appeared with that name. That way two
 * columns with the same name do not overwrite each other.
 */
function columnKeys(columns: readonly { name: string }[]): string[] {
  const times = new Map<string, number>();
  return columns.map((c) => {
    const n = (times.get(c.name) ?? 0) + 1;
    times.set(c.name, n);
    return `${n}:${c.name}`;
  });
}

/**
 * Joins what was just measured with what was already there: each column that still exists keeps its
 * label, its decimals, its format and its role. The name and the type come from the measurement. If
 * the type changed so that the format no longer fits (a number that becomes text), the format is
 * removed; and if it went from number to something else, or the other way round, the role goes back
 * to the corresponding one.
 */
export function mergeMeasuredColumns(
  previous: readonly DatasetColumn[],
  measured: readonly DatasetColumn[],
): DatasetColumn[] {
  const before = new Map(columnKeys(previous).map((key, i) => [key, previous[i]]));
  const keys = columnKeys(measured);
  return measured.map((column, i) => {
    const old = before.get(keys[i] ?? "");
    if (!old) return column;
    const sameKind = defaultColumnRole(old.type) === defaultColumnRole(column.type);
    const format =
      old.format !== null && formatFitsType(old.format, column.type) ? old.format : null;
    return {
      ...column,
      label: old.label,
      ...(old.type === column.type && old.dateUnit !== undefined ? { dateUnit: old.dateUnit } : {}),
      // Decimals are only valid with a number format: without it, they leave with the format.
      decimals: format !== null && isNumberFormat(format) ? old.decimals : null,
      // Currency and unit belong to their format: without it, they leave with it.
      currency: format === "currency" ? old.currency : null,
      unit: format === "number" ? old.unit : null,
      format,
      role: sameKind ? old.role : column.role,
    };
  });
}

// ── Schema change notice ───────────────────────────────────────────────────────────────

const changedColumn = z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH);

export const datasetSchemaChangeSchema = z.discriminatedUnion("kind", [
  /** There is a new column that the published version did not have. */
  z.strictObject({
    kind: z.literal("added"),
    column: changedColumn,
    type: z.enum(DATASET_COLUMN_TYPES),
  }),
  /** A column that the published version had is missing. Whatever uses it stops working. */
  z.strictObject({
    kind: z.literal("removed"),
    column: changedColumn,
    type: z.enum(DATASET_COLUMN_TYPES),
  }),
  /** The column is still there, with another type. */
  z.strictObject({
    kind: z.literal("retyped"),
    column: changedColumn,
    from: z.enum(DATASET_COLUMN_TYPES),
    to: z.enum(DATASET_COLUMN_TYPES),
  }),
  /**
   * The column is still there, in another place among those that did not change. Rows go by
   * position.
   */
  z.strictObject({
    kind: z.literal("moved"),
    column: changedColumn,
    from: z.number().int().min(0).max(DATASET_MAX_COLUMNS),
    to: z.number().int().min(0).max(DATASET_MAX_COLUMNS),
  }),
]);
export type DatasetSchemaChange = z.output<typeof datasetSchemaChangeSchema>;

export const DATASET_MAX_SCHEMA_CHANGES = 2 * DATASET_MAX_COLUMNS;

/**
 * What is stored in the dataset when a run of the published version does not fit the schema that
 * version stored.
 */
const datasetSchemaChangeV1Schema = z.strictObject({
  /** The published version it was compared with. */
  versionNumber: z.number().int().min(1),
  /** When this change was first seen, in ISO 8601. */
  detectedAt: z.string().min(1).max(40),
  changes: z.array(datasetSchemaChangeSchema).min(1).max(DATASET_MAX_SCHEMA_CHANGES),
});
export type DatasetSchemaChangeDocument = z.output<typeof datasetSchemaChangeV1Schema>;

export const datasetSchemaChangeDocument = defineDocument({
  kind: "dataset-schema-change",
  versions: { 1: datasetSchemaChangeV1Schema },
  current: datasetSchemaChangeV1Schema,
  upgrades: {},
});

/**
 * Compares the schema that a version stored with the one the source has just measured. Only what
 * breaks whoever consumes the columns counts: a missing column, a new one, a different type or a
 * different place. The settings (label, format, role) belong to whoever edits and are not compared.
 * Without changes it returns an empty list.
 */
export function compareResultSchemas(
  baseline: readonly Pick<DatasetColumn, "name" | "type">[],
  measured: readonly Pick<DatasetColumn, "name" | "type">[],
): DatasetSchemaChange[] {
  const baseKeys = columnKeys(baseline);
  const newKeys = columnKeys(measured);
  const inNew = new Map(newKeys.map((key, i) => [key, i]));
  const inBase = new Map(baseKeys.map((key, i) => [key, i]));
  const changes: DatasetSchemaChange[] = [];

  baseline.forEach((column, i) => {
    const at = inNew.get(baseKeys[i] ?? "");
    const now = at === undefined ? undefined : measured[at];
    if (!now) changes.push({ kind: "removed", column: column.name, type: column.type });
    else if (now.type !== column.type) {
      changes.push({ kind: "retyped", column: column.name, from: column.type, to: now.type });
    }
  });
  measured.forEach((column, i) => {
    if (!inBase.has(newKeys[i] ?? "")) {
      changes.push({ kind: "added", column: column.name, type: column.type });
    }
  });

  // Place: of the columns that are on both sides, those of the longest sequence that keeps the
  // previous order stay put; the others moved. So moving a column to the start names only that one,
  // and not all those that were shifted.
  const commonNew = newKeys.filter((key) => inBase.has(key));
  const still = longestIncreasing(commonNew.map((key) => inBase.get(key) ?? 0));
  commonNew.forEach((key, i) => {
    if (still.has(i)) return;
    const column = measured[inNew.get(key) ?? 0];
    if (column) {
      changes.push({
        kind: "moved",
        column: column.name,
        from: inBase.get(key) ?? 0,
        to: inNew.get(key) ?? 0,
      });
    }
  });
  return changes;
}

/**
 * The positions of one of the longest increasing sequences of `values` (distinct values). In n·log
 * n, so that a thousand columns do not cost a million steps.
 */
function longestIncreasing(values: readonly number[]): Set<number> {
  /** `tails[k]`: the position where the best sequence of length k + 1 seen so far ends. */
  const tails: number[] = [];
  const previous: number[] = values.map(() => -1);
  values.forEach((value, i) => {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((values[tails[middle] ?? 0] ?? 0) < value) low = middle + 1;
      else high = middle;
    }
    if (low > 0) previous[i] = tails[low - 1] ?? -1;
    tails[low] = i;
  });
  const out = new Set<number>();
  for (let at = tails[tails.length - 1] ?? -1; at !== -1; at = previous[at] ?? -1) out.add(at);
  return out;
}
