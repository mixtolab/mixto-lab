/**
 * The air between neighbouring bars and between the parts of a stack (ADR 0332). It used to be a
 * border of the background color, and a border is painted over the bar: with many categories the bar
 * was thinner than its border and was not seen. Here nothing is painted: each bar is laid out a
 * little smaller, in proportion to what it measures, and never less than a pixel.
 *
 * Where a bar starts, on the axis, there is no air: only between one part of a stack and the next.
 */
import { chartScale } from "@mixto/core";
import { FOLLOWS, UNSPOKEN } from "./declared";

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface BarData {
  count(): number;
  getItemLayout(index: number): Box | undefined;
}
interface BarSeries {
  get(key: "stack" | typeof FOLLOWS | typeof UNSPOKEN): unknown;
  /** The category axis: if it is horizontal, the bars grow upwards. */
  getBaseAxis(): { isHorizontal(): boolean };
  getData(): BarData;
}
/** What is used of the library's model. */
export interface BarAirModels {
  eachSeriesByType(type: "bar", each: (series: BarSeries) => void): void;
}

/** Of a thin bar, the part that becomes air. */
const THIN_SHARE = 1 / 8;
/** Two ends closer than this are the same place. */
const SAME = 0.5;

/** The boxes that already have their air: the library may run this stage twice over one layout. */
const aired = new WeakSet<Box>();

const known = (box: Box | undefined): box is Box =>
  box !== undefined && Number.isFinite(box.width) && Number.isFinite(box.height);

/** What it is compared with goes before its bar, as time goes. */
function swapPlaces(own: BarData, compared: BarData, side: "x" | "y"): void {
  for (let index = 0; index < compared.count(); index += 1) {
    const [a, b] = [own.getItemLayout(index), compared.getItemLayout(index)];
    if (a && b && !aired.has(a) && !aired.has(b)) [a[side], b[side]] = [b[side], a[side]];
  }
}

export function airBars(models: BarAirModels): void {
  let before: BarSeries | undefined;
  models.eachSeriesByType("bar", (series) => {
    if (series.get(FOLLOWS) === true && before) {
      const side = series.getBaseAxis().isHorizontal() ? "x" : "y";
      swapPlaces(before.getData(), series.getData(), side);
    }
    before = series;
  });
  /** Where the last part of each stack ended, by category and side of zero. */
  const ends = new Map<string, number>();
  models.eachSeriesByType("bar", (series) => {
    // What only holds up other bars is not seen, and neither is where it ends.
    if (series.get(UNSPOKEN) === true) return;
    const upright = series.getBaseAxis().isHorizontal();
    const [side, thick, from, long] = upright
      ? (["x", "width", "y", "height"] as const)
      : (["y", "height", "x", "width"] as const);
    const stack = series.get("stack");
    const data = series.getData();
    for (let index = 0; index < data.count(); index += 1) {
      const box = data.getItemLayout(index);
      if (!known(box) || aired.has(box)) continue;
      aired.add(box);
      const air = Math.min(
        chartScale.markGap,
        box[thick] * THIN_SHARE,
        Math.max(0, box[thick] - 1),
      );
      box[side] += air / 2;
      box[thick] -= air;
      const size = Math.abs(box[long]);
      if (typeof stack !== "string" || size === 0) continue;
      const sign = Math.sign(box[long]);
      const key = `${stack}\u0000${index}\u0000${sign}`;
      const last = ends.get(key);
      ends.set(key, box[from] + box[long]);
      if (last === undefined || Math.abs(last - box[from]) > SAME) continue;
      const joint = sign * Math.min(chartScale.markGap, Math.max(0, size - 1));
      box[from] += joint;
      box[long] -= joint;
    }
  });
}
