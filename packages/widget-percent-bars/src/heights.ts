/** How tall a bar is and how wide a cut name is: as a class says, in the space unit of the theme. */
// biome-ignore format: a list of names is read by lines
const HEIGHTS = [
  "h-4", "h-5", "h-6", "h-7", "h-8", "h-9", "h-10", "h-11", "h-12", "h-13", "h-14", "h-15",
  "h-16", "h-17", "h-18", "h-20", "h-22", "h-24",
] as const;
// biome-ignore format: see above
const WIDTHS = [
  "w-16", "w-20", "w-24", "w-28", "w-32", "w-36", "w-40", "w-44", "w-48", "w-52", "w-56", "w-60",
] as const;

export interface Sized {
  readonly units: number;
  readonly box: string;
}
const sized = (box: string): Sized => ({ units: Number(box.slice(2)), box });
const TALL = HEIGHTS.map(sized);
const WIDE = WIDTHS.map(sized);

const atMost = (sizes: readonly Sized[], units: number): Sized =>
  sizes.findLast((size) => size.units <= units) ?? sizes[0] ?? { units: 0, box: "" };

/** The tallest one that fits in so many units, or the lowest. */
export const heightFor = (units: number): Sized => atMost(TALL, units);
/** The widest one that fits in so many units; or the first one from it up that is enough. */
export function widthFor(units: number, most = units, isEnough?: (units: number) => boolean) {
  const first = atMost(WIDE, units);
  const wider = WIDE.filter((size) => size.units >= first.units && size.units <= most);
  return wider.find((size) => isEnough?.(size.units)) ?? first;
}
