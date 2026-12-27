/**
 * Cómo se muestra el valor de una celda de resultados. Los valores llegan en la forma común de
 * su tipo (fechas como texto ISO, decimales como texto, binarios codificados), así que aquí solo
 * se decide el texto y la alineación; no se cambia ninguna zona horaria ni formato de número.
 */
import type { DatasetColumnType } from "@mixto/core";

export interface CellView {
  text: string;
  /** `null`: el valor es nulo y la tabla muestra su marca. */
  isNull: boolean;
  align: "start" | "end";
}

/** Una celda no ocupa más que esto en pantalla; el resto se corta. */
export const MAX_CELL_CHARS = 300;

const NUMERIC: ReadonlySet<DatasetColumnType> = new Set(["integer", "decimal", "float"]);

function clip(text: string): string {
  return text.length > MAX_CELL_CHARS ? `${text.slice(0, MAX_CELL_CHARS)}…` : text;
}

export function cellView(value: unknown, type: DatasetColumnType): CellView {
  const align = NUMERIC.has(type) ? "end" : "start";
  if (value === null || value === undefined) return { text: "", isNull: true, align };
  if (typeof value === "string") return { text: clip(value), isNull: false, align };
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return { text: String(value), isNull: false, align };
  }
  try {
    return { text: clip(JSON.stringify(value) ?? ""), isNull: false, align };
  } catch {
    return { text: "", isNull: true, align };
  }
}
