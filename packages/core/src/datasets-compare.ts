/**
 * Comparar dos versiones de un dataset (o una versión con un borrador): qué líneas de la
 * consulta cambiaron, qué parámetros se agregaron, quitaron o cambiaron, y qué columnas del
 * resultado. Es una función pura: no lee la base ni cambia nada.
 */
import type { DatasetColumn, DatasetDefinition, DatasetParameter } from "./datasets";

/** Lo que se compara de cada lado. */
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
  /** Claves del parámetro que no valen lo mismo en los dos lados. */
  fields: string[];
}

export interface ColumnChange {
  name: string;
  from: DatasetColumn["type"];
  to: DatasetColumn["type"];
}

export interface ColumnAdjustment {
  name: string;
  /** Qué ajustes no valen lo mismo en los dos lados: `label`, `format`, `decimals`, `currency`, `unit`, `role`. */
  fields: string[];
}

export interface DatasetComparison {
  /**
   * Los dos lados son exactamente iguales: mismo texto y misma definición, también en el orden.
   * No se deduce del resumen de abajo, que agrupa por nombre y puede pasar por alto un cambio
   * (por ejemplo, entre dos parámetros con el mismo nombre en un borrador a medias).
   */
  identical: boolean;
  query: {
    changed: boolean;
    /**
     * El detalle línea por línea, o `null` si los textos son tan largos que no se calcula (el
     * texto cambió, pero no se dice dónde).
     */
    lines: LineChange[] | null;
  };
  parameters: {
    added: string[];
    removed: string[];
    changed: ParameterChange[];
    /** Los mismos parámetros en otro orden. */
    reordered: boolean;
  };
  columns: {
    added: DatasetColumn[];
    removed: DatasetColumn[];
    changed: ColumnChange[];
    /** Columnas con otros ajustes (etiqueta, formato, decimales, rol), con los campos. */
    adjusted: ColumnAdjustment[];
    /** Las mismas columnas en otro orden. Importa: las filas van por posición. */
    reordered: boolean;
  };
}

/** Tope del trabajo del diff: líneas distintas en el medio de los dos textos. */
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

  // Subsecuencia común más larga sobre lo que queda en el medio.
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
 * Las columnas por nombre. Una fuente puede dar dos columnas con el mismo nombre: la segunda se
 * anota aparte (con su número de aparición) para que no pise a la primera.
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

/** Los ajustes de una columna que quien edita puede cambiar. */
const COLUMN_SETTINGS = ["label", "format", "decimals", "currency", "unit", "role"] as const;

/** Las claves que están en los dos lados, ¿van en el mismo orden? */
function sameOrder(a: ReadonlyMap<string, unknown>, b: ReadonlyMap<string, unknown>): boolean {
  const left = [...a.keys()].filter((key) => b.has(key));
  const right = [...b.keys()].filter((key) => a.has(key));
  return left.every((key, index) => key === right[index]);
}

/** Compara `from` (la más vieja o la de referencia) con `to`. */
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
