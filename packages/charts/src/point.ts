/**
 * The column someone points at (ADR 0339), for whoever writes something about it outside the chart:
 * its place, where it is, and where every line goes, so as not to cover them.
 */
import type { init } from "./lib";

export interface ChartPoint {
  /** The place of the category, from 0. */
  readonly index: number;
  /** Where it is, in pixels from the left edge of the chart. */
  readonly x: number;
  /** Where each point of the lines fell. */
  readonly marks: readonly { readonly x: number; readonly y: number }[];
}

type Chart = Pick<
  ReturnType<typeof init>,
  "on" | "convertToPixel" | "dispatchAction" | "getHeight"
>;

interface PointModels {
  eachSeriesByType(
    type: "line",
    each: (series: {
      getData(): { getLayout(key: "points"): ArrayLike<number> | undefined };
    }) => void,
  ): void;
}

function marksOf(chart: Chart): ChartPoint["marks"] {
  const marks: { x: number; y: number }[] = [];
  const models = (chart as unknown as { getModel(): PointModels }).getModel();
  models.eachSeriesByType("line", (series) => {
    const points = series.getData().getLayout("points") ?? [];
    for (let at = 0; at + 1 < points.length; at += 2) {
      const [x = Number.NaN, y = Number.NaN] = [points[at], points[at + 1]];
      if (Number.isFinite(x) && Number.isFinite(y)) marks.push({ x, y });
    }
  });
  return marks;
}

const placeOf = (chart: Chart, index: number) =>
  Number(chart.convertToPixel({ xAxisIndex: 0 }, index));

/** The place of the category an event of the pointer is about, or `null`. */
export function pointedAt(event: unknown): number | null {
  const axes = (event as { axesInfo?: readonly { axisDim?: string; value?: unknown }[] }).axesInfo;
  const value = axes?.find((axis) => axis.axisDim === "x")?.value;
  return typeof value === "number" ? value : null;
}

/** Tells each time another column is pointed at, and `null` when none is. */
export function listenPoints(chart: Chart, onPoint: (point: ChartPoint | null) => void): void {
  let last: number | null = null;
  chart.on("updateAxisPointer", (event) => {
    const index = pointedAt(event);
    if (index === last) return;
    last = index;
    onPoint(index === null ? null : { index, x: placeOf(chart, index), marks: marksOf(chart) });
  });
}

/** Points at a column as the cursor would, or at none. */
export function pointAt(chart: Chart, index: number | null): void {
  chart.dispatchAction(
    index === null
      ? { type: "updateAxisPointer", currTrigger: "leave" }
      : {
          type: "updateAxisPointer",
          currTrigger: "mousemove",
          x: placeOf(chart, index),
          y: chart.getHeight() / 2,
        },
  );
}
