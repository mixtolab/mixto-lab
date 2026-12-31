/**
 * Points that are not joined (`stems` of a line, ADR 0361). Between two names there is nothing: a
 * line from one to the next would draw a path that does not exist. Each value is a point on a stem
 * that stands on zero, so its height says how much it is.
 *
 * The points are the library's own. The stems are drawn beside them and follow them frame by frame.
 */
import { chartScale } from "@mixto/core";
import { CONTINUES, STEMS } from "./declared";
import { type Drawing, type Loose, stem } from "./lib";

/** What is foreseen stands on a stem that is cut. */
const DASHED = [3, 3];

interface StemPiece {
  readonly type: string;
  readonly z: number;
  readonly parent?: {
    getClipPath(): { readonly shape: { readonly x?: number; readonly width?: number } } | undefined;
  };
}
interface StemSeries {
  get(key: typeof STEMS | typeof CONTINUES | "yAxisIndex"): unknown;
  getData(): {
    getLayout(key: "points"): ArrayLike<number> | undefined;
    getVisual(key: "style"): { readonly fill?: unknown; readonly stroke?: unknown } | undefined;
  };
}
/** What is used of the library's chart. */
export interface StemsChart {
  getModel(): { eachSeriesByType(type: "line", each: (series: StemSeries) => void): void };
  getViewOfSeriesModel(series: StemSeries): {
    readonly group: { traverse(each: (piece: StemPiece) => void): void };
  };
  convertToPixel(finder: { yAxisIndex: number }, value: number): number;
}

/** Whether some line of the option stands on stems. */
export const hasStems = (option: Readonly<Record<string, unknown>>): boolean =>
  Array.isArray(option.series) &&
  option.series.some((one) => one !== null && typeof one === "object" && one[STEMS] === true);

function stemsOf(chart: StemsChart): Loose[] {
  const made: Loose[] = [];
  chart.getModel().eachSeriesByType("line", (series) => {
    if (series.get(STEMS) !== true) return;
    const data = series.getData();
    const points = data.getLayout("points") ?? [];
    const look = data.getVisual("style");
    const zero = chart.convertToPixel({ yAxisIndex: Number(series.get("yAxisIndex") ?? 0) }, 0);
    let line: StemPiece | null = null;
    chart.getViewOfSeriesModel(series).group.traverse((piece) => {
      if (piece.type === "ec-polyline") line = piece;
    });
    const drawn = line as StemPiece | null;
    // They come in with their points: the library uncovers a line from left to right.
    const clip = drawn?.parent?.getClipPath()?.shape;
    const seen = clip ? (clip.x ?? 0) + (clip.width ?? 0) : Number.POSITIVE_INFINITY;
    const style = {
      stroke: look?.fill ?? look?.stroke,
      lineWidth: chartScale.lineWidth,
      opacity: chartScale.comparedOpacity,
      ...(series.get(CONTINUES) === true ? { lineDash: DASHED } : {}),
    };
    for (let at = 0; at + 1 < points.length; at += 2) {
      const [x = Number.NaN, y = Number.NaN] = [points[at], points[at + 1]];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(zero) || x > seen)
        continue;
      made.push(stem({ x, from: zero, to: y }, style, drawn?.z ?? 0));
    }
  });
  return made;
}

/** Keeps the stems under their points. `sync` is called on each frame. */
export function stems(chart: StemsChart, drawing: Drawing) {
  let pieces: Loose[] = [];
  let before = "[]";
  return () => {
    const made = stemsOf(chart);
    const now = JSON.stringify(made.map((one) => ["shape" in one ? one.shape : null, one.style]));
    if (now === before) return;
    before = now;
    for (const piece of pieces) drawing.remove(piece);
    pieces = made;
    for (const piece of pieces) drawing.add(piece);
  };
}
