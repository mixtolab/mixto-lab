/**
 * What is known of the figures of a column when they are looked at together: the highest, the one in
 * the middle, the place of each one, and the outline they draw (ADR 0450). Always of all the rows
 * that arrived, so that it does not change while whoever looks filters them. Only arithmetic.
 */
import type { TableColumn } from "./cell";
import { numeric } from "./rows";

type Rows = readonly (readonly unknown[])[];

export interface Facts {
  /** The figures, from the lowest to the highest. */
  readonly sorted: Float64Array;
  /** How many rows have none. */
  readonly missing: number;
}

/** The figure a row says in a column; `null` if it says none. */
export function figureAt(col: TableColumn, row: readonly unknown[], index: number): number | null {
  if (col.said !== null) return col.said.figure(row[col.at], col.other(row, index));
  const number = numeric(row[col.at]);
  return Number.isNaN(number) ? null : number;
}

/** How much a row changed in a column; `null` if it is not known. */
export const changeAt = (col: TableColumn, row: readonly unknown[], index: number): number | null =>
  col.moved?.figure(row[col.at], col.previous?.(index)) ?? null;

/** The rows with the widest changes of a column: what goes up the most, down the most, and one without. */
export function widestChanges(col: TableColumn, rows: Rows): readonly number[] {
  let [up, down, none] = [-1, -1, -1];
  let [most, least] = [0, 0];
  rows.forEach((row, index) => {
    const change = changeAt(col, row, index);
    if (change === null) {
      if (none < 0) none = index;
      return;
    }
    if (up < 0 || change > most) [up, most] = [index, change];
    if (down < 0 || change < least) [down, least] = [index, change];
  });
  return [...new Set([up, down, none])].filter((index) => index >= 0);
}

export function factsOf(
  rows: Rows,
  of: (row: readonly unknown[], index: number) => number | null,
): Facts {
  const found = new Float64Array(rows.length);
  let size = 0;
  rows.forEach((row, index) => {
    const figure = of(row, index);
    if (figure === null || Number.isNaN(figure)) return;
    found[size] = figure;
    size += 1;
  });
  return { sorted: found.slice(0, size).sort(), missing: rows.length - size };
}

/** The one in the middle; `null` if there is none. */
export function medianOf({ sorted }: Facts): number | null {
  const half = sorted.length >> 1;
  const high = sorted[half];
  if (high === undefined) return null;
  return sorted.length % 2 === 1 ? high : ((sorted[half - 1] ?? high) + high) / 2;
}

/** The place of a figure counting from the highest: 1 is the highest, and equal ones share it. */
export function rankOf({ sorted }: Facts, figure: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const half = (low + high) >> 1;
    if ((sorted[half] ?? 0) > figure) high = half;
    else low = half + 1;
  }
  return sorted.length - low + 1;
}

/** Where each figure falls in the outline of its column, from 0 to 100. */
export interface Outline {
  /** Where what is filled starts. */
  readonly base: number;
  readonly at: (figure: number) => number;
}

/**
 * The outline of some figures: from `base` (0, or the goal) to each one. What is marked with a line
 * (`mark`: a limit) is always in it, with a bit of room after it.
 */
export function outlineOf({ sorted }: Facts, base = 0, mark: number | null = null): Outline {
  const beyond = mark === null ? base : mark + Math.abs(mark - base) * 0.05;
  const low = Math.min(base, sorted[0] ?? base, mark ?? base);
  const high = Math.max(base, sorted.at(-1) ?? base, beyond);
  const size = high - low || 1;
  const at = (figure: number) => Math.round(((figure - low) / size) * 10_000) / 100;
  return { base: at(base), at };
}

/** Whether the rows come sorted by what this column says, either way. One alone is not an order. */
export function comesSorted(
  rows: readonly (readonly unknown[])[],
  figureOf: (row: readonly unknown[], index: number) => number | null,
): boolean {
  let way = 0;
  let last: number | null = null;
  for (let index = 0; index < rows.length; index += 1) {
    const figure = figureOf(rows[index] ?? [], index);
    // Those without a figure go at the end, wherever the rest go.
    if (figure === null) continue;
    if (last !== null && figure !== last) {
      const now = figure > last ? 1 : -1;
      if (way !== 0 && way !== now) return false;
      way = now;
    }
    last = figure;
  }
  return way !== 0;
}
