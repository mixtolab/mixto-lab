/**
 * What opens under a row (ADR 0450): its whole name if it is cut, what it was worth before, the one
 * in the middle and its place, each one under its figure. On a narrow table there is no room for
 * that, and all its columns go one under the other.
 *
 * Each line is as tall as a row, so that only the rows in sight have to be drawn: a line is one more
 * number among those of the rows (`groupEntries`), from 2^30 up.
 */

export type DetailKind = "name" | "before" | "median" | "rank" | "column";

export interface Detail {
  readonly row: number;
  readonly kind: DetailKind;
  /** Which one of its kind: the line of the name, or the place of the column in the list. */
  readonly at: number;
}

const FIRST = 2 ** 30;
/** The lines a row may open: 4 of its name, 3 of its figures and one for each column. */
const LINES = 64;
const KINDS = ["before", "rank", "median"] as const;
/** What of a figure may go under it. */
export type Under = (typeof KINDS)[number];
export const isUnder = (fact: string): fact is Under => KINDS.some((kind) => kind === fact);
/** A name takes at most this many lines; past that, whoever reads it has it whole in the card. */
export const NAME_LINES = 4;
const COLUMNS_FROM = NAME_LINES + KINDS.length;

export const isDetail = (entry: number): boolean => entry >= FIRST;

export function detailOf(entry: number): Detail {
  const line = (entry - FIRST) % LINES;
  const row = Math.floor((entry - FIRST) / LINES);
  const kind = KINDS[line - NAME_LINES];
  if (line < NAME_LINES) return { row, kind: "name", at: line };
  return kind ? { row, kind, at: 0 } : { row, kind: "column", at: line - COLUMNS_FROM };
}

const entryOf = (row: number, line: number) => FIRST + row * LINES + line;

export interface Opens {
  /** How many lines the whole name of a row takes; 0 if it already is whole. */
  readonly nameLines: (row: number) => number;
  /** What goes under its figures, in its order. */
  readonly under: readonly Under[];
  /** How many columns are listed one under the other; 0: each line goes under its figures. */
  readonly listed: number;
}

/** The lines a row opens, in the order they are read. */
export function detailsOf(row: number, opens: Opens): readonly number[] {
  const lines = Array.from({ length: Math.min(NAME_LINES, opens.nameLines(row)) }, (_, i) =>
    entryOf(row, i),
  );
  if (opens.listed > 0) {
    for (let i = 0; i < opens.listed; i += 1) lines.push(entryOf(row, COLUMNS_FROM + i));
    return lines;
  }
  for (const kind of opens.under) lines.push(entryOf(row, NAME_LINES + KINDS.indexOf(kind)));
  return lines;
}

/** The rows with what each open one has under it. Nothing is copied while none is open. */
export function withDetails(
  entries: ArrayLike<number>,
  open: ReadonlySet<number>,
  opens: Opens,
): ArrayLike<number> {
  if (open.size === 0) return entries;
  const all: number[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i] ?? 0;
    all.push(entry);
    if (entry >= 0 && open.has(entry)) all.push(...detailsOf(entry, opens));
  }
  return all;
}
