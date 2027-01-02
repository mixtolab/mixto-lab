/**
 * Where what is said of a point goes (ADR 0413): beside it, without covering it, nor its name, nor
 * those of the ones near it. It may cover what is around the drawing before any of that.
 */
import type { Box } from "./frame";

/** What there is to keep clear, and how much it matters. */
export interface Kept {
  readonly box: Box;
  readonly weight: number;
}

const AIR = 14;
const STEP = 12;
const EDGE = 4;
/** How much worse it is to be this far from the point, for each pixel, than to cover one. */
const FAR = 1.5;
const ASIDE = 12;

const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
  Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

export function cardPlace({
  at: [x, y],
  card: [width, height],
  within: [left, top, right, bottom],
  kept,
}: {
  at: readonly [x: number, y: number];
  card: readonly [width: number, height: number];
  within: Box;
  kept: readonly Kept[];
}): readonly [x: number, y: number] {
  const clampX = (value: number) => Math.max(left + EDGE, Math.min(right - EDGE - width, value));
  const clampY = (value: number) => Math.max(top + EDGE, Math.min(bottom - EDGE - height, value));
  const spots: (readonly [number, number])[] = [];
  // At each side, going up and down; over it and under it, going to each side.
  for (let moved = 0; moved <= Math.max(width, height); moved += STEP) {
    for (const way of moved === 0 ? [0] : [-moved, moved]) {
      const [down, across] = [y - height / 2 + way, x - width / 2 + way];
      for (const away of [AIR, AIR * 3, AIR * 6]) {
        spots.push([x + away, down], [x - away - width, down]);
        spots.push([across, y - away - height], [across, y + away]);
      }
    }
  }
  let best: readonly [number, number] = [clampX(x + AIR), clampY(y - height / 2)];
  let least = Number.POSITIVE_INFINITY;
  for (const spot of spots) {
    const [cardX, cardY] = [clampX(spot[0]), clampY(spot[1])];
    const box: Box = [cardX, cardY, cardX + width, cardY + height];
    const covers = kept.reduce((sum, one) => sum + overlap(box, one.box) * one.weight, 0);
    const [nearX, nearY] = [
      Math.max(cardX - x, 0, x - cardX - width),
      Math.max(cardY - y, 0, y - cardY - height),
    ];
    // Level with it, and at its side before over it or under it: that is where it is looked for.
    const off =
      nearX > 0
        ? Math.abs(cardY + height / 2 - y) * 0.2
        : ASIDE + Math.abs(cardX + width / 2 - x) * 0.2;
    const cost = covers + (Math.hypot(nearX, nearY) + off) * FAR;
    if (cost < least) {
      least = cost;
      best = [cardX, cardY];
    }
  }
  return [Math.round(best[0]), Math.round(best[1])];
}
