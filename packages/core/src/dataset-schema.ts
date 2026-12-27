/**
 * El esquema del resultado de un dataset (tarea 14 de F1, ADR 0038): cómo se guardan las
 * columnas que mide el motor, cómo se conservan los ajustes de quien las edita cuando se mide
 * de nuevo, y cómo se detecta que la fuente cambió una columna.
 *
 * Todo es puro: sin base ni red. Lo usan el editor (al medir un borrador) y el servidor (al
 * ejecutar la versión publicada).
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

// ── Normalizar lo que entrega la fuente ────────────────────────────────────────────────

/** Una columna tal como la entrega el motor: el nombre puede venir vacío, largo o repetido. */
export interface MeasuredColumn {
  name: string;
  type: DatasetColumn["type"];
}

/** Por qué se cambió el nombre de una columna al guardarla. */
export type ColumnNameAdjustment = "empty" | "too_long";

export interface NormalizedColumns {
  columns: DatasetColumn[];
  /** Las columnas cuyo nombre se cambió, por posición (desde 0). */
  adjusted: { position: number; reason: ColumnNameAdjustment }[];
}

/** El prefijo del nombre que se da a una columna que la fuente no nombró. */
export const UNNAMED_COLUMN_PREFIX = "column_";

/** Corta a `max` unidades sin partir un par sustituto (un emoji, por ejemplo) por la mitad. */
function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  const splitsPair = last >= 0xd800 && last <= 0xdbff;
  return text.slice(0, splitsPair ? max - 1 : max);
}

/**
 * Deja las columnas de un resultado como se guardan. Reglas (ADR 0038):
 * - Un nombre vacío, o solo de espacios, pasa a `column_<posición>` (la posición cuenta desde
 *   1). Las filas van por posición, así que la columna sigue siendo la misma mientras no cambie
 *   de lugar.
 * - Un nombre de más de 300 caracteres se corta en 300. Dos nombres largos que empiezan igual
 *   quedan repetidos, y se distinguen por su lugar, como dos columnas con el mismo nombre.
 * - Los demás nombres se guardan tal como los dio la fuente, sin recortar espacios ni cambiar
 *   mayúsculas: el nombre es la identidad de la columna al avisar un cambio.
 * - Más de `DATASET_MAX_COLUMNS` columnas no se guardan: devuelve `null`.
 */
export function normalizeResultColumns(
  measured: readonly MeasuredColumn[],
): NormalizedColumns | null {
  if (measured.length > DATASET_MAX_COLUMNS) return null;
  const adjusted: NormalizedColumns["adjusted"] = [];
  const columns = measured.map((column, position) => {
    let name = column.name;
    if (name.trim() === "") {
      adjusted.push({ position, reason: "empty" });
      name = `${UNNAMED_COLUMN_PREFIX}${position + 1}`;
    } else if (name.length > DATASET_COLUMN_NAME_MAX_LENGTH) {
      adjusted.push({ position, reason: "too_long" });
      name = cutText(name, DATASET_COLUMN_NAME_MAX_LENGTH);
    }
    return plainColumn(name, column.type);
  });
  return { columns, adjusted };
}

/**
 * Llave de una columna: su nombre y cuántas veces apareció ya con ese nombre. Así dos columnas
 * con el mismo nombre no se pisan.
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
 * Junta lo recién medido con lo que ya estaba: cada columna que sigue existiendo conserva su
 * etiqueta, sus decimales, su formato y su rol. El nombre y el tipo salen de la medición. Si el
 * tipo cambió de modo que el formato ya no calza (un número que pasa a texto), el formato se
 * quita; y si pasó de número a otra cosa, o al revés, el rol vuelve al que corresponde.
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
      // Los decimales solo valen con un formato de número: sin él, se van con el formato.
      decimals: format !== null && isNumberFormat(format) ? old.decimals : null,
      // La moneda y la unidad son de su formato: sin él, se van con él.
      currency: format === "currency" ? old.currency : null,
      unit: format === "number" ? old.unit : null,
      format,
      role: sameKind ? old.role : column.role,
    };
  });
}

// ── Aviso de cambio de esquema ─────────────────────────────────────────────────────────

const changedColumn = z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH);

export const datasetSchemaChangeSchema = z.discriminatedUnion("kind", [
  /** Hay una columna nueva que la versión publicada no tenía. */
  z.strictObject({
    kind: z.literal("added"),
    column: changedColumn,
    type: z.enum(DATASET_COLUMN_TYPES),
  }),
  /** Falta una columna que la versión publicada tenía. Lo que la use deja de funcionar. */
  z.strictObject({
    kind: z.literal("removed"),
    column: changedColumn,
    type: z.enum(DATASET_COLUMN_TYPES),
  }),
  /** La columna sigue, con otro tipo. */
  z.strictObject({
    kind: z.literal("retyped"),
    column: changedColumn,
    from: z.enum(DATASET_COLUMN_TYPES),
    to: z.enum(DATASET_COLUMN_TYPES),
  }),
  /** La columna sigue, en otro lugar entre las que no cambiaron. Las filas van por posición. */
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
 * Lo que se guarda en el dataset cuando una ejecución de la versión publicada no calza con el
 * esquema que esa versión guardó.
 */
const datasetSchemaChangeV1Schema = z.strictObject({
  /** La versión publicada con la que se comparó. */
  versionNumber: z.number().int().min(1),
  /** Cuándo se vio por primera vez este cambio, en ISO 8601. */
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
 * Compara el esquema que guardó una versión con el que acaba de medir la fuente. Solo cuenta lo
 * que rompe a quien consume las columnas: una columna que falta, una nueva, un tipo distinto o
 * un lugar distinto. Los ajustes (etiqueta, formato, rol) son de quien edita y no se comparan.
 * Sin cambios devuelve una lista vacía.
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

  // Lugar: de las columnas que están en los dos lados, se quedan quietas las de la secuencia más
  // larga que conserva el orden de antes; las demás se movieron. Así mover una columna al
  // principio nombra solo esa, y no a todas las que quedaron corridas.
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
 * Las posiciones de una de las secuencias crecientes más largas de `values` (valores distintos).
 * En n·log n, para que mil columnas no cuesten un millón de pasos.
 */
function longestIncreasing(values: readonly number[]): Set<number> {
  /** `tails[k]`: la posición donde termina la mejor secuencia de largo k + 1 vista hasta ahora. */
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
