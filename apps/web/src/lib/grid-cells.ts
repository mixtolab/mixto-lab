/**
 * How the value of a result cell is shown. Values arrive in the common form of their type (dates as
 * ISO text, decimals as text, binaries encoded), so here only the text and the alignment are
 * decided; no time zone or number format is changed.
 */
import type { DatasetColumnType } from "@mixto/core";

export interface CellView {
  text: string;
  /** `null`: the value is null and the table shows its mark. */
  isNull: boolean;
  align: "start" | "end";
}

/** A cell takes no more than this on screen; the rest is cut. */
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
