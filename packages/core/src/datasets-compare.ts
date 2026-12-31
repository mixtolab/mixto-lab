/**
 * Comparing two versions of a dataset (or a version with a draft): which lines of the query
 * changed, which parameters were added, removed or changed, and which result columns. It is a pure
 * function: it does not read the database or change anything.
 */
import type { DatasetColumn, DatasetDefinition, DatasetParameter } from "./datasets";

/** What is compared on each side. */
export interface DatasetContent {
  query: string;
  definition: DatasetDefinition;
}

export interface LineChange {
  kind: "same" | "added" | "removed";
  text: string;
}

export interface ParameterChange {
  name: string;
  /** Keys of the parameter that are not worth the same on both sides. */
  fields: string[];
}

export interface ColumnChange {
  name: string;
  from: DatasetColumn["type"];
  to: DatasetColumn["type"];
}

export interface ColumnAdjustment {
  name: string;
  /**
   * Which settings are not worth the same on both sides: `label`, `format`, `decimals`, `currency`, `unit`,
   * `role`.
   */
  fields: string[];
}

export interface DatasetComparison {
  /**
   * The two sides are exactly equal: same text and same definition, also in the order. It is not
   * deduced from the summary below, which groups by name and can miss a change (for example,
   * between two parameters with the same name in a half-done draft).
   */
  identical: boolean;
  query: {
    changed: boolean;
    /**
     * The line-by-line detail, or `null` if the texts are so long that it is not computed (the text
     * changed, but it is not said where).
     */
    lines: LineChange[] | null;
  };
  parameters: {
    added: string[];
    removed: string[];
    changed: ParameterChange[];
    /** The same parameters in another order. */
    reordered: boolean;
  };
  columns: {
    added: DatasetColumn[];
    removed: DatasetColumn[];
    changed: ColumnChange[];
    /** Columns with other settings (label, format, decimals, role), with the fields. */
    adjusted: ColumnAdjustment[];
    /** The same columns in another order. It matters: rows go by position. */
    reordered: boolean;
  };
}

/** Cap on the work of the diff: different lines in the middle of the two texts. */
const MAX_DIFF_CELLS = 4_000_000;

function lineDiff(a: string[], b: string[]): LineChange[] | null {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  if (midA.length * midB.length > MAX_DIFF_CELLS) return null;

  // Longest common subsequence over what remains in the middle.
  const width = midB.length + 1;
  const table = new Uint32Array((midA.length + 1) * width);
  for (let i = midA.length - 1; i >= 0; i -= 1) {
    for (let j = midB.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        midA[i] === midB[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  const out: LineChange[] = a.slice(0, start).map((text) => ({ kind: "same", text }));
  let i = 0;
  let j = 0;
  while (i < midA.length || j < midB.length) {
    const left = midA[i];
    const right = midB[j];
    if (left !== undefined && right !== undefined && left === right) {
      out.push({ kind: "same", text: left });
      i += 1;
      j += 1;
    } else if (
      right === undefined ||
      (left !== undefined && (table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0))
    ) {
      if (left !== undefined) out.push({ kind: "removed", text: left });
      i += 1;
    } else {
      out.push({ kind: "added", text: right });
      j += 1;
    }
  }
  for (const text of a.slice(endA)) out.push({ kind: "same", text });
  return out;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(
    (key) =>
      Object.hasOwn(b, key) &&
      deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  );
}

function changedFields(a: DatasetParameter, b: DatasetParameter): string[] {
  const left = a as unknown as Record<string, unknown>;
  const right = b as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].filter((key) => !deepEqual(left[key], right[key])).sort();
}

/**
 * The columns by name. A source can give two columns with the same name: the second one is recorded
 * apart (with its occurrence number) so that it does not overwrite the first.
 */
function keyedColumns(columns: readonly DatasetColumn[]): Map<string, DatasetColumn> {
  const times = new Map<string, number>();
  const out = new Map<string, DatasetColumn>();
  for (const column of columns) {
    const n = (times.get(column.name) ?? 0) + 1;
    times.set(column.name, n);
    out.set(`${n}:${column.name}`, column);
  }
  return out;
}

/** The settings of a column that whoever edits can change. */
const COLUMN_SETTINGS = [
  "label",
  "format",
  "decimals",
  "currency",
  "unit",
  "dateUnit",
  "role",
] as const;

/** Do the keys that are on both sides go in the same order? */
function sameOrder(a: ReadonlyMap<string, unknown>, b: ReadonlyMap<string, unknown>): boolean {
  const left = [...a.keys()].filter((key) => b.has(key));
  const right = [...b.keys()].filter((key) => a.has(key));
  return left.every((key, index) => key === right[index]);
}

/** Compares `from` (the older one or the reference one) with `to`. */
export function compareDatasetContents(
  from: DatasetContent,
  to: DatasetContent,
): DatasetComparison {
  const queryChanged = from.query !== to.query;
  const lines = queryChanged ? lineDiff(from.query.split("\n"), to.query.split("\n")) : null;

  const before = new Map(from.definition.parameters.map((p) => [p.name, p]));
  const after = new Map(to.definition.parameters.map((p) => [p.name, p]));
  const added = [...after.keys()].filter((name) => !before.has(name));
  const removed = [...before.keys()].filter((name) => !after.has(name));
  const changed: ParameterChange[] = [];
  for (const [name, left] of before) {
    const right = after.get(name);
    if (!right) continue;
    const fields = changedFields(left, right);
    if (fields.length > 0) changed.push({ name, fields });
  }
  const reordered = !sameOrder(before, after);

  const columnsBefore = keyedColumns(from.definition.columns);
  const columnsAfter = keyedColumns(to.definition.columns);
  const columnChanges: ColumnChange[] = [];
  const columnAdjustments: ColumnAdjustment[] = [];
  for (const [key, left] of columnsBefore) {
    const right = columnsAfter.get(key);
    if (!right) continue;
    if (right.type !== left.type) {
      columnChanges.push({ name: left.name, from: left.type, to: right.type });
    }
    const fields = COLUMN_SETTINGS.filter((field) => left[field] !== right[field]);
    if (fields.length > 0) columnAdjustments.push({ name: left.name, fields });
  }
  const columns = {
    added: [...columnsAfter].filter(([key]) => !columnsBefore.has(key)).map(([, c]) => c),
    removed: [...columnsBefore].filter(([key]) => !columnsAfter.has(key)).map(([, c]) => c),
    changed: columnChanges,
    adjusted: columnAdjustments,
    reordered: !sameOrder(columnsBefore, columnsAfter),
  };

  const identical = !queryChanged && deepEqual(from.definition, to.definition);

  return {
    identical,
    query: { changed: queryChanged, lines },
    parameters: { added, removed, changed, reordered },
    columns,
  };
}
