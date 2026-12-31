/** The sparkline: from a result to the points and the stroke. Without a chart library. */
import type { WidgetResult } from "@mixto/widgets";
import { LINE_BEND } from "./choices";
import { slotIndex, toNumber } from "./numbers";

/** Cap of points of the sparkline and of its table: with more, the last ones remain. */
export const MAX_TREND_POINTS = 366;

/**
 * The drawing box. They are not pixels: the drawing stretches to its cell
 * (`preserveAspectRatio="none"`) and the strokes keep their thickness (`vector-effect`).
 */
export const SPARK_WIDTH = 100;
export const SPARK_HEIGHT = 100;

export interface TrendPoint {
  /** The place of its row in the result: it does not repeat, even if the date repeats. */
  readonly id: number;
  /** The value of the axis slot, as it arrived (it is written with the format function). */
  readonly axis: unknown;
  readonly value: number;
  /** The value of the slot as it arrived, to write it with the shape of its column. */
  readonly raw: unknown;
}

export interface Trend {
  readonly points: readonly TrendPoint[];
  readonly axisColumn: number;
  readonly valueColumn: number;
  /** There were more points than the cap: only the last ones are there. */
  readonly cut: boolean;
}

/**
 * The points of the additional `trend` shape, from oldest to newest. Values that are not numbers
 * are left out. It is sorted by date only if all can be read: with one that cannot, the order of
 * the shape remains.
 */
export function trendOf(result: WidgetResult | undefined, position = 0): Trend | null {
  if (!result) return null;
  const axisColumn = slotIndex(result, "axis");
  // With several indicators, the one that follows each is in its same place in the slot.
  const valueColumn = slotIndex(result, "values", position);
  if (axisColumn < 0 || valueColumn < 0) return null;
  const read = result.rows.flatMap((row, id) => {
    const value = toNumber(row[valueColumn]);
    return value === null ? [] : [{ id, axis: row[axisColumn], value, raw: row[valueColumn] }];
  });
  const times = read.map((point) => Date.parse(String(point.axis)));
  const ordered = times.every((time) => !Number.isNaN(time))
    ? read
        .map((point, i) => ({ point, time: times[i] ?? 0 }))
        .sort((a, b) => a.time - b.time)
        .map(({ point }) => point)
    : read;
  const cut = ordered.length > MAX_TREND_POINTS;
  const points = cut ? ordered.slice(-MAX_TREND_POINTS) : ordered;
  return points.length === 0 ? null : { points, axisColumn, valueColumn, cut };
}

/**
 * The points of the lowest and the highest value, to write them from the data as it arrived: the
 * `value` of a point went through `Number` and, with more than 15 digits, it would be written with
 * others.
 */
export function extremes(points: readonly TrendPoint[]): {
  low: TrendPoint | undefined;
  high: TrendPoint | undefined;
} {
  let low = points[0];
  let high = points[0];
  for (const point of points) {
    if (low === undefined || point.value < low.value) low = point;
    if (high === undefined || point.value > high.value) high = point;
  }
  return { low, high };
}

/**
 * A drawing coordinate, to two decimals. It is not a number that is shown: it goes to the stroke.
 */
const at = (n: number) => String(Math.round(n * 100) / 100);

/** Where each value falls in the box: from left to right, the highest on top. */
export function sparkPoints(values: readonly number[]): { x: number; y: number }[] {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = high - low;
  const step = values.length > 1 ? SPARK_WIDTH / (values.length - 1) : 0;
  return values.map((value, i) => ({
    // A single point goes at the end, where the newest one goes.
    x: values.length > 1 ? i * step : SPARK_WIDTH,
    // A flat series goes through the middle.
    y: span === 0 ? SPARK_HEIGHT / 2 : (1 - (value - low) / span) * SPARK_HEIGHT,
  }));
}

/**
 * From point to point, straight or curved. The curve is level at each point, as in the charts
 * (`line-curve.ts` of the chart layer): it does not go over or under two neighbors, and its last
 * step is the same drawn alone.
 */
const through = (points: readonly { x: number; y: number }[], smooth: boolean) =>
  points
    .map(({ x, y }, i) => {
      const before = points[i - 1];
      if (!before) return `M${at(x)} ${at(y)}`;
      if (!smooth) return `L${at(x)} ${at(y)}`;
      const reach = (x - before.x) * LINE_BEND;
      return `C${at(before.x + reach)} ${at(before.y)} ${at(x - reach)} ${at(y)} ${at(x)} ${at(y)}`;
    })
    .join(" ");

/** The stroke of the series. With fewer than two points there is no line to draw: empty. */
export function sparkPath(values: readonly number[], smooth = false): string {
  return values.length < 2 ? "" : through(sparkPoints(values), smooth);
}

/** The last step of the series, on the same scale as `sparkPath`: what the accent color marks. */
export function sparkTail(values: readonly number[], smooth = false): string {
  return through(sparkPoints(values).slice(-2), smooth);
}

/**
 * The point of the last value: a stroke almost without length which, with a round cap, looks like a
 * circle of the stroke's thickness. A `<circle>` would be deformed on stretching the drawing.
 */
export function sparkDot(values: readonly number[]): string {
  const last = sparkPoints(values).at(-1);
  return last ? `M${at(last.x)} ${at(last.y)}h0.01` : "";
}
