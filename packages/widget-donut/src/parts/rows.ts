/** How tall the lines of the table are, and how many fit. Each height is that of a class. */
import type { RowHeight } from "./options";

export interface RowSize {
  /** In the space unit of the theme. */
  readonly units: number;
  readonly row: string;
}

const SIZES: Readonly<Record<RowHeight, readonly [RowSize, ...RowSize[]]>> = {
  tight: [
    { units: 6, row: "h-6" },
    { units: 6.5, row: "h-6.5" },
    { units: 7, row: "h-7" },
  ],
  roomy: [
    { units: 7.5, row: "h-7.5" },
    { units: 8, row: "h-8" },
    { units: 9, row: "h-9" },
  ],
};
/** The head of the table, and what goes between what is drawn and what is subtracted. */
export const HEAD = { units: 5, row: "h-5" } as const;
export const CUT = { units: 6, row: "h-6" } as const;

export const lowest = (height: RowHeight): RowSize => SIZES[height][0];

/** The tallest one with which `count` lines fit, or the lowest. */
export function rowFor(height: RowHeight, count: number, room: number, unit: number): RowSize {
  const [low, ...taller] = SIZES[height];
  return taller.findLast(({ units }) => count * units * unit <= room) ?? low;
}
