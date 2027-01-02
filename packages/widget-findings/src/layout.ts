/**
 * How the room of the cell is shared out (ADR 0411): what it says is always whole, the drawing keeps
 * a height where the line is still read, and the list gives way before it. What is left over is for
 * the drawing. A cell that is too small for all this grows.
 */
import type { Height } from "./options";
import { type Columns, fitGroups, type Placing, placeGroups } from "./rows";

/** From this width on what it says goes beside the drawing. */
export const BESIDE = 760;
/** What it says, beside the drawing: in units of space, with its class. */
export const SAID = { units: 73, width: "w-73" } as const;
const NARROW = 520;
/** From these widths the list goes in two columns and in three. */
const TWO = 640;
const THREE = 1040;

/** The heights of the drawing, in units of space. */
const HEIGHTS: Readonly<Record<Exclude<Height, "auto">, number>> = {
  small: 30,
  medium: 42,
  large: 56,
};
const AUTO = { least: 30, usual: 40 } as const;
export const QUIET = { units: 8.5, row: "min-h-8.5" } as const;

export interface Layout {
  readonly beside: boolean;
  readonly isNarrow: boolean;
  readonly list: Columns;
  /** In pixels. */
  readonly plot: number;
  /** What everything takes at the least: the cell is never lower. */
  readonly least: number;
}

export const columnsIn = (width: number): number => (width >= THREE ? 3 : width >= TWO ? 2 : 1);

export function layoutOf({
  width,
  height,
  said,
  space,
  drawing,
  quiet,
  isOpen,
  placing,
}: {
  width: number;
  height: number;
  /** How tall what it says is, as it came out on the page. */
  said: number;
  space: number;
  /** `null`, there is nothing to draw. */
  drawing: Height | null;
  quiet: boolean;
  /** Somebody asked to see more: it is all seen, and the cell grows. */
  isOpen: boolean;
  placing: Placing;
}): Layout {
  const beside = drawing !== null && width >= BESIDE;
  const fixed = drawing === null ? 0 : drawing === "auto" ? null : HEIGHTS[drawing] * space;
  const front = (plot: number) => (beside ? Math.max(said, plot) : said + plot);
  const rest = quiet ? QUIET.units * space : 0;
  const all = Math.min(placing.most, placing.groups.length);
  const smallest = isOpen
    ? placeGroups({ ...placing, most: all })
    : placeGroups({ ...placing, most: Math.min(1, all), each: 1 });
  const plotLeast = fixed ?? AUTO.least * space;
  const least = front(plotLeast) + smallest.height * space + rest;
  const room = Math.max(height, least);
  // First the drawing at its usual height, then as much of the list as fits, and then the rest of it.
  const free = room - rest - smallest.height * space;
  const plotUsual = fixed ?? Math.min(AUTO.usual * space, beside ? free : free - said);
  const list = isOpen ? smallest : fitGroups(placing, (room - rest - front(plotUsual)) / space);
  const left = room - rest - list.height * space - (beside ? 0 : said);
  const plot = fixed ?? Math.max(plotUsual, left);
  return { beside, isNarrow: width < NARROW, list, plot, least };
}
