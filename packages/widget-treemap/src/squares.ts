/**
 * How a surface is split in rectangles, each one as large as what it is worth (ADR 0442): the largest
 * goes first, and each row takes the ones that leave them closest to a square. They are split in a
 * narrower surface and then stretched, so they come out wider than tall: a name is a line.
 */
export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export function squared(sizes: readonly number[], box: Box, wide = 1): readonly Box[] {
  const all = sizes.reduce((sum, size) => sum + size, 0);
  const none = { x: box.x, y: box.y, width: 0, height: 0 };
  if (all <= 0 || box.width <= 0 || box.height <= 0) return sizes.map(() => none);
  let left: Box = { x: 0, y: 0, width: box.width / wide, height: box.height };
  const scale = (left.width * left.height) / all;
  const found: Box[] = [];
  let at = 0;
  while (at < sizes.length) {
    const short = Math.min(left.width, left.height);
    const row: number[] = [];
    let [sum, worst] = [0, Number.POSITIVE_INFINITY];
    for (const size of sizes.slice(at)) {
      const area = size * scale;
      const thick = (sum + area) / short;
      const next = Math.max(...[...row, area].map((one) => apart(one / thick, thick)));
      if (next > worst) break;
      row.push(area);
      [sum, worst] = [sum + area, next];
    }
    const thick = short > 0 ? sum / short : 0;
    const across = left.width >= left.height;
    let along = 0;
    for (const area of row) {
      const long = thick > 0 ? area / thick : 0;
      found.push(
        across
          ? { x: left.x, y: left.y + along, width: thick, height: long }
          : { x: left.x + along, y: left.y, width: long, height: thick },
      );
      along += long;
    }
    left = across
      ? { ...left, x: left.x + thick, width: Math.max(0, left.width - thick) }
      : { ...left, y: left.y + thick, height: Math.max(0, left.height - thick) };
    at += row.length;
  }
  return found.map(({ x, y, width, height }) => ({
    x: box.x + x * wide,
    y: box.y + y,
    width: width * wide,
    height,
  }));
}

/** How far a rectangle is from a square; one without a side is as far as it can be. */
const apart = (one: number, other: number): number =>
  one > 0 && other > 0 ? Math.max(one / other, other / one) : Number.MAX_VALUE;
