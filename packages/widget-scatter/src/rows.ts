/**
 * What the list beside the drawing says, in the room it has (ADR 0413). It goes as the drawing does:
 * above, those over what was expected; in the middle, how many are usual; below, those under it.
 * Every height is that of a class, counted in the space unit of the theme, so that the band of the
 * drawing can get to its own line.
 */
import type { Star } from "./options";
import { isLoud, type Point, type Reading } from "./read";

export const HEAD_ROW = { units: 6, row: "h-6" } as const;
/** With the name of each measure in two lines. */
export const TALL_HEAD = { units: 9, row: "h-9" } as const;
export const ROW = { units: 7, row: "h-7" } as const;
/** For a finger. */
export const TOUCH_ROW = { units: 8, row: "h-8" } as const;
/** With a name in two lines. */
export const TALL_ROW = { units: 10, row: "h-10" } as const;
export const USUAL_ROW = { units: 8, row: "h-8" } as const;
/** With from where to where each measure is usual. */
export const TALL_USUAL = { units: 11, row: "h-11" } as const;
/** Over the first line and under the last one. */
export const LIST_PAD = 1.5;

/** With the whole list open, more than these are looked for by their name. */
export const MOST_LISTED = 500;

export type Head = "over" | "under" | "star" | "all" | "found";
export type Item = { readonly units: number } & (
  | { readonly is: "head"; readonly of: Head; readonly count: number; readonly named: boolean }
  | { readonly is: "point"; readonly point: Point; readonly loud: boolean }
  | { readonly is: "usual"; readonly count: number }
  /** Those that do not fit; `first`, none of them was listed. */
  | { readonly is: "more"; readonly count: number; readonly first: boolean }
);

interface Heights {
  /** The room there is, in units; `null`, all it takes. */
  readonly room: number | null;
  readonly row: number;
  readonly head: number;
  readonly usual: number;
  readonly isTall: (point: Point) => boolean;
}

const unitsOf = (items: readonly Item[]) => items.reduce((sum, { units }) => sum + units, 0);

/** From the first line to the middle of what is usual, in units; `null`, it is not said. */
export function usualPlace(items: readonly Item[]): readonly [from: number, to: number] | null {
  const at = items.findIndex(({ is }) => is === "usual");
  if (at < 0) return null;
  const from = LIST_PAD + unitsOf(items.slice(0, at));
  return [from, from + (items[at]?.units ?? 0)];
}

const byGap = (a: Point, b: Point) =>
  (b.gap ?? b.off * b.far) - (a.gap ?? a.off * a.far) || b.v - a.v;

/** Those to be read first: by how far they are or, if nothing says it, from the highest. */
export function orderOf(reading: Reading, star: Star): (a: Point, b: Point) => number {
  if (reading.kind === "follow" || reading.kind === "center") return byGap;
  return (a, b) => Number(isLoud(reading, star, b)) - Number(isLoud(reading, star, a)) || b.v - a.v;
}

export function itemsOf({
  reading,
  star,
  loud,
  isLit,
  found,
  open,
  heights: { room, row, head, usual, isTall },
}: {
  reading: Reading;
  star: Star;
  loud: readonly Point[];
  /** Those of the group that was chosen, or all of them. */
  isLit: (point: Point) => boolean;
  /** What was looked for; `null`, nothing was. */
  found: readonly Point[] | null;
  open: boolean;
  heights: Heights;
}): readonly Item[] {
  const { kind, points } = reading;
  const lineOf = (point: Point): Item => ({
    is: "point",
    point,
    loud: isLoud(reading, star, point),
    units: isTall(point) ? Math.max(row, TALL_ROW.units) : row,
  });
  const headOf = (of: Head, count: number, named = true): Item => ({
    is: "head",
    of,
    count,
    named,
    units: named ? head : HEAD_ROW.units,
  });
  const moreOf = (count: number, listed: number): readonly Item[] =>
    count > 0 ? [{ is: "more", count, first: listed === 0, units: row }] : [];
  const whole = (list: readonly Point[], of: Head): readonly Item[] => [
    headOf(of, list.length, list.length > 0),
    ...list.slice(0, MOST_LISTED).map(lineOf),
    ...moreOf(list.length - MOST_LISTED, MOST_LISTED),
  ];
  if (found) return whole(found, "found");
  const lit = points.filter(isLit);
  const sorted = () => [...lit].sort(orderOf(reading, star));
  if (open) return whole(sorted(), "all");

  const space = room === null ? Number.POSITIVE_INFINITY : room - LIST_PAD * 2;
  /** As many as fit under what is already there, with a line that says how many more there are. */
  const fitted = (list: readonly Point[], before: readonly Item[], after: number) => {
    const lines = list.slice(0, MOST_LISTED).map(lineOf);
    const taken = (count: number) =>
      unitsOf(before) + after + unitsOf(lines.slice(0, count)) + (count < list.length ? row : 0);
    let count = lines.length;
    while (count > 0 && taken(count) > space) count -= 1;
    return [...before, ...lines.slice(0, count), ...moreOf(list.length - count, count)];
  };

  const starred = kind === "corners" && reading.counts !== null && star !== "none";
  if (kind === "none" || kind === "few" || (kind === "corners" && !starred)) {
    return fitted(sorted(), [headOf("all", lit.length)], 0);
  }
  const quiet: Item = {
    is: "usual",
    count: lit.filter((point) => !isLoud(reading, star, point)).length,
    units: usual,
  };
  const loudOnes = loud.filter(isLit);
  if (starred) return [...fitted(loudOnes, [headOf("star", loudOnes.length)], usual), quiet];

  // What goes out the most is at the two ends; what does not fit leaves from the longer side.
  const over = loudOnes.filter(({ off }) => off > 0).sort(byGap);
  const under = loudOnes.filter(({ off }) => off < 0).sort(byGap);
  const side = (of: Head, list: readonly Point[], count: number, named: boolean) => {
    if (list.length === 0) return [];
    const first = of === "over";
    const lines = (first ? list.slice(0, count) : list.slice(list.length - count)).map(lineOf);
    const more = moreOf(list.length - count, count);
    return [headOf(of, list.length, named), ...(first ? [...lines, ...more] : [...more, ...lines])];
  };
  const both = (a: number, b: number): readonly Item[] => [
    ...side("over", over, a, true),
    ...(over.length + under.length === 0 ? [headOf("all", lit.length)] : []),
    quiet,
    ...side("under", under, b, over.length === 0),
  ];
  let [a, b] = [over.length, under.length];
  while (a + b > 0 && unitsOf(both(a, b)) > space) {
    if (a >= b) a -= 1;
    else b -= 1;
  }
  const said = both(a, b);
  const quietOnes = lit.filter((point) => !isLoud(reading, star, point));
  const left = space - unitsOf(said);
  // With few of them, all are there, each one in its place.
  if (loudOnes.length > 0) {
    const lines = quietOnes.length <= 12 ? [...quietOnes].sort(byGap).map(lineOf) : [];
    if (lines.length === 0 || unitsOf(lines) > left) return said;
    const at = said.indexOf(quiet) + 1;
    return [...said.slice(0, at), ...lines, ...said.slice(at)];
  }
  // With nobody out, the ones that are nearest to it.
  const nearest = [...quietOnes].sort((one, other) => other.far - one.far || other.v - one.v);
  const lines = nearest.map(lineOf);
  let count = Math.min(lines.length, MOST_LISTED);
  while (count > 0 && unitsOf(lines.slice(0, count)) + (count < lines.length ? row : 0) > left) {
    count -= 1;
  }
  return [
    ...said,
    ...nearest.slice(0, count).sort(byGap).map(lineOf),
    ...(count > 0 ? moreOf(lines.length - count, count) : []),
  ];
}
