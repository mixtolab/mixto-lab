/**
 * Several bars of the same length, in pixels (ADR 0441). The part they are compared by starts at the
 * same edge in all of them, so that it is compared with the eye, and the others go behind it in their
 * order. What is over what it is compared with is strong, and what is missing, an empty stretch.
 */
import type { Bar, Cell } from "./crossing";
import type { Against } from "./options";

const AIR = 1.5;
/** Under this a difference is not seen: it would be a line beside another one. */
const SEEN = 0.75;
/** Between what is written and the line that crosses it, or the ends of its stretch. */
const CLEAR = 4;

export interface Band {
  readonly cell: Cell;
  readonly from: number;
  readonly to: number;
  readonly first: boolean;
  /** Its place among the ones that go behind: two together are told apart. */
  readonly turn: number;
}

export interface Bands {
  readonly bar: Bar;
  readonly bands: readonly Band[];
  /** Of the first one: what it had, what it has of more and what it is missing. */
  readonly had: readonly [number, number];
  readonly added: readonly [number, number];
  readonly lost: readonly [number, number];
}

const NONE = [0, 0] as const;

/** `long`: how long each bar is. `whole`: the share of the first one in everything. */
export function bandsOf(
  bar: Bar,
  subject: string,
  long: number,
  against: Against,
  whole: number | null,
): Bands {
  const ordered = [
    ...bar.cells.filter(({ of }) => of === subject),
    ...bar.cells.filter(({ of }) => of !== subject),
  ];
  let at = 0;
  const all = ordered.map((cell, index): Band => {
    const from = at;
    at += (cell.share ?? 0) * long;
    // The air between two of them comes out of the one that goes after.
    const gap = index === 0 || from === 0 ? 0 : AIR;
    return {
      cell,
      from: Math.min(from + gap, at),
      to: at,
      first: cell.of === subject,
      turn: index,
    };
  });
  const bands = all.filter(({ from, to }) => to > from);
  const [first] = ordered;
  const share = (first?.of === subject ? first.share : null) ?? 0;
  const from = against === "whole" ? whole : against === "change" ? (first?.was ?? null) : null;
  // All of them together are not over themselves.
  const reference = bar.kind === "whole" && against === "whole" ? null : from;
  const end = share * long;
  if (reference === null) return { bar, bands, had: [0, end], added: NONE, lost: NONE };
  const edge = reference * long;
  const far = Math.abs(end - edge) >= SEEN;
  return {
    bar,
    bands,
    had: [0, far ? Math.min(end, edge) : end],
    added: far && end > edge ? [edge, end] : NONE,
    lost: far && edge > end ? [end, edge] : NONE,
  };
}

/** Where something is written in the middle of a stretch, out of the way of a line that crosses it. */
export function clearOf(
  [from, to]: readonly [number, number],
  wide: number,
  line: number | null,
): number | null {
  const crosses = line !== null && line > from && line < to;
  const sides: readonly (readonly [number, number])[] = crosses
    ? [
        [from, line],
        [line, to],
      ]
    : [[from, to]];
  const [start, end] = sides.reduce((best, side) =>
    side[1] - side[0] > best[1] - best[0] ? side : best,
  );
  return end - start >= wide + 2 * CLEAR ? (start + end - wide) / 2 : null;
}
