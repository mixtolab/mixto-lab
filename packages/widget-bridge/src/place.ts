/**
 * Where the figure of a stretch goes: inside it, if it fits and its color is the whole one; if not,
 * beside it, on the side it goes to. What crosses every line (where it starts, where it gets to, zero)
 * is only under a figure when it is that or writing it over its own stretch.
 */
import type { Letter } from "@mixto/widgets-kit/parts/room";

/** In pixels: between a stretch and its figure, around it inside, and on both sides of a line. */
const AFTER = 5;
const INSIDE = 6;
const CLEAR = 4;
/** What is said of a stretch goes a little stronger than the letter that measures it. */
export const STRONGER = 1.05;

export interface Placed {
  readonly text: string;
  /** Where it starts, in pixels. */
  readonly x: number;
  /** It is written over its stretch. */
  readonly inside: boolean;
  /** There was room for it, and nothing of what it is about is under it. */
  readonly fits: boolean;
}

/** The same place, or past the lines that would go through it. */
function clear(x: number, wide: number, lines: readonly number[], way: 1 | -1): number {
  let at = x;
  // Past one it may get to the next: each of them is looked at as many times as there are.
  for (const _ of lines) {
    for (const line of lines) {
      if (line <= at - CLEAR || line >= at + wide + CLEAR) continue;
      at = way > 0 ? line + AFTER : line - AFTER - wide;
    }
  }
  return at;
}

export function placeFigure({
  text,
  letter,
  from,
  to,
  full,
  lines,
  long,
}: {
  text: string;
  letter: Letter;
  /** Where its stretch starts and where it ends: it may go back. */
  from: number;
  to: number;
  full: boolean;
  lines: readonly number[];
  /** What the drawing takes, from 0. */
  long: number;
}): Placed {
  const wide = letter.widthOf(text);
  const [left, right] = [Math.min(from, to), Math.max(from, to)];
  if (full && right - left >= wide + 2 * INSIDE) {
    return { text, x: (left + right - wide) / 2, inside: true, fits: true };
  }
  const [after, before] = [right + AFTER, left - AFTER - wide];
  const sides = (clears: boolean) => {
    const both = clears
      ? [clear(after, wide, lines, 1), clear(before, wide, lines, -1)]
      : [after, before];
    return to >= from ? both : both.toReversed();
  };
  // With no room on any side it stays in the drawing: read over something is better than cut.
  const x = [...sides(true), ...sides(false)].find((one) => one >= 0 && one + wide <= long);
  return {
    text,
    x: x ?? Math.max(0, to >= from ? long - wide : 0),
    inside: false,
    fits: x !== undefined,
  };
}

/** The figure of an end: beside its point, or at the end of its bar or inside it. */
export function placeEnd({
  text,
  letter,
  at,
  zero,
  long,
}: {
  text: string;
  letter: Letter;
  at: number;
  /** Where its bar starts; `null`, it is only a point. */
  zero: number | null;
  long: number;
}): Omit<Placed, "fits"> {
  const wide = letter.widthOf(text);
  const point = zero === null ? CLEAR : 0;
  const right = Math.max(at, zero ?? at) + point + AFTER;
  if (right + wide <= long) return { text, x: right, inside: false };
  const left = Math.min(at, zero ?? at);
  if (zero !== null && Math.abs(at - zero) >= wide + 2 * INSIDE) {
    return { text, x: Math.max(at, zero) - INSIDE - wide, inside: true };
  }
  return { text, x: Math.max(0, left - point - AFTER - wide), inside: false };
}
