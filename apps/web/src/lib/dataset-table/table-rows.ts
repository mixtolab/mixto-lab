/**
 * The rows of a table as its screen reads them: those the source brought and, beside them, what is worked out
 * here over each one (ADR 0520). A column that is worked out is not written into the rows: changing its formula
 * touches nothing of the others.
 */
import type { RunColumnDto } from "@/lib/dataset-api";

export type Rows = readonly (readonly unknown[])[];
/** The value of a column in a row, by the place of the row. With the same one, the same values. */
export type Cells = (row: number) => unknown;

export interface TableColumn extends RunColumnDto {
  /** It is calculated, and what is needed for it is missing: it has no value anywhere. */
  readonly unmade?: true;
}

export interface TableRows {
  readonly columns: readonly TableColumn[];
  readonly rows: Rows;
  /** The values of the last columns, which the rows do not bring. */
  readonly own?: readonly Cells[];
  /** There are more than these. */
  readonly truncated: boolean;
  /** How many there are in all, when some were looked for and it could be counted. */
  readonly matching?: number | null | undefined;
}

/** How a column is read, by its place. */
export function cellsOf(
  { columns, rows, own }: Pick<TableRows, "columns" | "rows" | "own">,
  at: number,
): Cells {
  const made = own?.[at - (columns.length - own.length)];
  return made ?? ((row) => rows[row]?.[at]);
}
