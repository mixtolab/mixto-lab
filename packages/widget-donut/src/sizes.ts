/**
 * How wide a hoop can be: as wide as a class says, in the space unit of the theme. How tall it is
 * comes out of its drawing. Each name is written whole, so that Tailwind finds it.
 */
// biome-ignore format: a list of names is read by lines
const WIDTHS = [
  "w-8", "w-10", "w-12", "w-14", "w-16", "w-18", "w-20", "w-22", "w-24", "w-26", "w-28", "w-30",
  "w-32", "w-34", "w-36", "w-38", "w-40", "w-42", "w-44", "w-46", "w-48", "w-50", "w-52",
  "w-54", "w-56", "w-58", "w-60", "w-62", "w-64", "w-66", "w-68", "w-70", "w-72", "w-74",
  "w-76", "w-78", "w-80", "w-84", "w-88", "w-92", "w-96", "w-100", "w-104", "w-108", "w-112",
  "w-116", "w-120", "w-124", "w-128", "w-132", "w-136", "w-140", "w-144",
] as const;
const SIZES = WIDTHS.map((box) => ({ box, units: Number(box.slice(2)) }));

export interface HoopSize {
  /** In pixels. */
  readonly side: number;
  /** The space unit of the theme, in pixels: what its class counts with. */
  readonly unit: number;
  readonly box: string;
}

/** The largest one that fits in `side`, or the smallest there is. */
export function sizeFor(side: number, unit: number): HoopSize {
  const { units, box } = SIZES.findLast(({ units }) => units * unit <= side) ?? {
    units: 8,
    box: WIDTHS[0],
  };
  return { side: units * unit, unit, box };
}
