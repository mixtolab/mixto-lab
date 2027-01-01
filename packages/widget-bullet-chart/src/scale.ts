/**
 * The scale of the bullet indicator and what is drawn on it: the background ranges, the value bar
 * and the goal mark. The positions are drawing coordinates (from 0 to `SCALE_WIDTH`), not numbers
 * that are shown: that is why `Number` is used here. What is written comes from the data as it
 * arrived, in the component (ADR 0173, «What is assumed»).
 */
import type { GoodWhen } from "@mixto/widgets-kit/choices";
import { edgesOf, type State, type Zone } from "./zones";

/** The width of the drawing. They are not pixels: the drawing stretches to its cell. */
export const SCALE_WIDTH = 100;
/** The height of the drawing, in the same units. The ranges take it whole. */
export const SCALE_HEIGHT = 12;
/** The value bar takes the middle third of the height. */
const BAR_TOP = 4;
const BAR_HEIGHT = 4;
/** The goal mark leaves a little air above and below. */
const MARK_TOP = 1;
const MARK_BOTTOM = 11;

/** How many ranges it admits: three, like those of a traffic light (bad, fair, good). */
export const MAX_RANGES = 3;

/**
 * The tone of each range, from worst to best: the steps of a single tone of the theme, as the base
 * of ADR 0198 asks («Data: quantity», for heat maps and ranges). The best range takes step 1, the
 * same as the rail without ranges; the worst, the most intense. They are whole classes so that
 * Tailwind sees them (ADR 0209).
 */
const BAND_FILLS: readonly string[] = [
  "fill-chart-sequential-3",
  "fill-chart-sequential-2",
  "fill-chart-sequential-1",
];
/** Without ranges, the rail is just one: step 1. */
export const TRACK_FILL = "fill-chart-sequential-1";

export interface Scale {
  /** Where the scale starts and where it ends, in the units of the value. */
  readonly start: number;
  readonly end: number;
}

/** A background range: from where to where it goes, on the drawing, and its tone. */
export interface Band {
  readonly from: number;
  readonly to: number;
  readonly fill: string;
}

/** A drawing coordinate, to two decimals. */
const at = (n: number) => String(Math.round(n * 100) / 100);

/**
 * The limits of the ranges: those that are numbers, from lowest to highest and without repeats, up
 * to `MAX_RANGES`. Each limit is where a range ends; what goes past the last one belongs to the
 * last.
 */
export function boundsOf(values: readonly (number | null)[]): number[] {
  const numbers = values.filter((value): value is number => value !== null);
  return [...new Set(numbers)].sort((a, b) => a - b).slice(0, MAX_RANGES);
}

/**
 * The scale: from the lowest to the highest of what has to be shown, with zero always inside (the
 * bar is born at zero). `null` if there is nothing to measure (everything is zero).
 */
export function scaleOf(values: readonly (number | null)[]): Scale | null {
  const numbers = values.filter((value): value is number => value !== null);
  const start = Math.min(0, ...numbers);
  const end = Math.max(0, ...numbers);
  return end > start ? { start, end } : null;
}

/** Where a value falls on the drawing, clipped to the scale. */
export function positionOf(scale: Scale, value: number): number {
  const share = (value - scale.start) / (scale.end - scale.start);
  return Math.min(Math.max(share, 0), 1) * SCALE_WIDTH;
}

/**
 * The background ranges, in scale order. With the limits `b1 < b2 < b3`, the ranges go from the
 * start of the scale to `b1`, from `b1` to `b2` and from `b2` to the end: the last limit only says
 * how far, at least, the scale reaches (`scaleOf` includes it). The tone goes from worst to best
 * according to which direction is good: if good means rising (or «ninguna»), the worst is the bottom
 * one; if good means falling, the top one. A single limit separates nothing: one background remains,
 * as without ranges.
 */
export function bandsOf(scale: Scale, bounds: readonly number[], goodWhen: GoodWhen): Band[] {
  const count = Math.min(bounds.length, MAX_RANGES);
  if (count === 0) return [];
  const edges = [scale.start, ...bounds.slice(0, count - 1), scale.end];
  const fills = count === 1 ? [TRACK_FILL] : BAND_FILLS.slice(MAX_RANGES - count);
  const ordered = goodWhen === "down" ? [...fills].reverse() : fills;
  return Array.from({ length: count }, (_, i) => ({
    from: positionOf(scale, edges[i] ?? scale.start),
    to: positionOf(scale, edges[i + 1] ?? scale.end),
    fill: ordered[i] ?? TRACK_FILL,
  }));
}

const STATE_FILL: Record<State, string> = {
  good: "fill-chart-sequential-1",
  watch: "fill-chart-sequential-2",
  bad: "fill-chart-sequential-3",
};

/** Up to where the scale goes, at least, to see the zones at the ends: as far as one inside. */
export function endsOf(zones: readonly Zone[]): readonly number[] {
  const edges = edgesOf(zones);
  const [first, second, last] = [edges[0], edges[1], edges.at(-1)];
  if (first === undefined || last === undefined) return [];
  const inner = second === undefined ? Math.abs(first) || 1 : second - first;
  return first < 0 ? [first - inner, last + inner] : [last + inner];
}

/** The background of the zones written by hand (ADR 0376), each one by what it means to be in it. */
export const bandsOfZones = (scale: Scale, zones: readonly Zone[]): Band[] =>
  zones.flatMap(({ from, is }, i) => {
    const band = {
      from: positionOf(scale, Math.max(scale.start, from)),
      to: positionOf(scale, Math.min(scale.end, zones[i + 1]?.from ?? scale.end)),
      fill: STATE_FILL[is],
    };
    return band.to > band.from ? [band] : [];
  });

/** The stroke of a rectangle that takes the whole height, from `from` to `to`. */
export function bandPath(band: Band): string {
  return `M${at(band.from)} 0H${at(band.to)}V${SCALE_HEIGHT}H${at(band.from)}Z`;
}

/** The value bar: from zero to the value, to the right or to the left. */
export function barPath(scale: Scale, value: number): string {
  const zero = positionOf(scale, 0);
  const to = positionOf(scale, value);
  if (to === zero) return "";
  const [left, right] = to > zero ? [zero, to] : [to, zero];
  return `M${at(left)} ${BAR_TOP}H${at(right)}V${BAR_TOP + BAR_HEIGHT}H${at(left)}Z`;
}

/** The goal mark: a vertical stripe at its place. */
export function markPath(scale: Scale, goal: number): string {
  const x = at(positionOf(scale, goal));
  return `M${x} ${MARK_TOP}V${MARK_BOTTOM}`;
}
