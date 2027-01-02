/**
 * Where each figure goes. The scale follows the way and not the zero: between two figures that are far
 * from it, the causes would be slivers. The ends are two lines and not two bars, so nothing that is cut
 * passes for whole. Where the way comes near to zero, or goes through it, zero is there.
 */
import { withoutNoise } from "@mixto/core/format";
import type { FromZero } from "./options";

/** How much of the largest figure the way goes through, to have room for zero too. */
const NEAR_ZERO = 0.35;
/** In pixels: between two marks of the scale. */
const BETWEEN_MARKS = 90;

export interface Scale {
  readonly at: (value: number) => number;
  /** Zero is in it: the ends are bars that start there. */
  readonly zero: boolean;
  readonly marks: readonly number[];
}

/** The next round step: 1, 2 or 5 of its size. */
function stepOver(rough: number): number {
  const size = 10 ** Math.floor(Math.log10(rough));
  return ([1, 2, 5].find((times) => times * size >= rough) ?? 10) * size;
}

/** `before` and `after`: the room for the figures at both ends, in pixels. */
export function scaleOf(
  levels: readonly number[],
  {
    fromZero,
    long,
    before,
    after,
  }: { fromZero: FromZero; long: number; before: number; after: number },
): Scale {
  let [low, high] = [Math.min(...levels), Math.max(...levels)];
  const zero =
    fromZero === "always" ||
    (low <= 0 && high >= 0) ||
    (fromZero === "auto" && high - low >= NEAR_ZERO * Math.max(Math.abs(high), Math.abs(low)));
  if (zero) [low, high] = [Math.min(0, low), Math.max(0, high)];
  // One that did not move has no way: it goes in the middle of what is as large as it.
  if (low === high) {
    const around = Math.abs(low) / 2 || 1;
    [low, high] = [low - around, high + around];
  }
  const each = Math.max(1, long - before - after) / (high - low);
  const at = (value: number) => before + (value - low) * each;
  const step = stepOver((high - low) / Math.max(2, Math.floor(long / BETWEEN_MARKS)));
  const [first, last] = [low - before / each, high + after / each];
  const marks: number[] = [];
  for (let turn = Math.ceil(first / step); turn * step <= last; turn += 1) {
    // Counting the steps, and not adding them: a tenth added ten times is not one.
    marks.push(withoutNoise(turn * step) || 0);
  }
  return { at, zero, marks };
}
