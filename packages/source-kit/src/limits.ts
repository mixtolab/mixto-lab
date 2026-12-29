/**
 * The caps of a table read as text, and what a cell is. The connectors that build a table from text
 * share them (a file, a sheet of an online spreadsheet): the same number in all, defined only once.
 */

/** A value of a cell: its text, or `null` if it came empty and without quotes. */
export type Cell = string | null;

/**
 * A row of text and what it takes up in the file: what it weighs while waiting in a batch. `line`
 * is its number in the file, when it is not the order in which it arrives (in a sheet of a
 * workbook, a row without values does not arrive, but it has its number).
 */
export interface TextRow {
  readonly cells: Cell[];
  readonly chars: number;
  readonly line?: number;
}

/** Text rows gathered before delivering them. */
export const PARSED_BATCH_ROWS = 2000;

/** The longest a value may be. With an unclosed quote, the whole file would be one. */
export const MAX_CELL_CHARS = 1_000_000;

/**
 * The values a row may bring: the width of the widest table that is loaded. Without a cap, a line
 * of pure separators builds a row of millions of values, and everything done afterwards per column
 * (names, types) costs that same amount for each row.
 */
export const MAX_ROW_CELLS = 1000;

/**
 * The most a row takes up, in characters: as it comes in the file (with its separators and quotes)
 * and also once converted. Without this cap, a row of a thousand values of a million characters is
 * a thousand million in memory at once, and the only thing bounding it was the size the
 * installation accepts on upload. It is the same cap as a batch: a batch never weighs more than
 * two.
 */
export const MAX_ROW_CHARS = 8 * 1024 * 1024;

/**
 * The most a batch weighs, in characters, besides the row cap. With very long rows, a batch counted
 * only in rows would be the whole file in memory. It is measured twice, and whatever arrives first
 * cuts: what the already converted values weigh and what their rows take up in the file (a text
 * value is a piece of the chunk read, and while it lives it retains that chunk).
 */
export const MAX_BATCH_CHARS = 8 * 1024 * 1024;
