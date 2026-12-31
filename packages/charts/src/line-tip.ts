/**
 * The tip of a line while it is drawn (ADR 0302). The library uncovers a line from left to right
 * but shows its last point only when it gets there: until then nothing leads the eye. Here a point
 * like that one goes at the edge of what is uncovered and, on arriving, bounces once and leaves its
 * place to the real one.
 */
import { chartScale } from "@mixto/core";
import { durationScale } from "@mixto/core/motion";
import { STEMS } from "./declared";
import { cssEasing, type Drawing, dot } from "./lib";

/** The look of a point, as the library keeps it. */
export type PointLook = Readonly<Record<string, unknown>>;

/** A point of the library: it waits for its turn at size zero and then grows. */
export interface MovingPoint {
  stopAnimation(scope: undefined, atItsEnd: boolean): unknown;
}

/** What is used of the library's model. */
export interface LineTipModels {
  eachSeriesByType(
    type: "line",
    each: (series: {
      get(key: "showSymbol" | "smooth" | "step" | typeof STEMS): unknown;
      getBaseAxis(): { dim: string };
      /** The area of the plot. */
      readonly coordinateSystem: { getArea(): { readonly x: number; readonly width: number } };
      getData(): {
        count(): number;
        /** Where each point fell: x and y, one after the other. */
        getLayout(key: "points"): ArrayLike<number> | undefined;
        getItemVisual(index: number, key: "style"): PointLook;
        eachItemGraphicEl(each: (point: MovingPoint) => void): void;
      };
    }) => void,
  ): void;
}

export interface LineTip {
  readonly points: ArrayLike<number>;
  readonly end: { readonly x: number; readonly y: number };
  readonly style: PointLook;
  /** Between which places goes the edge of what is uncovered. */
  readonly edge: { readonly from: number; readonly to: number };
}

/** How high the line goes at `x`, or `null` where there is no line. */
export function heightAt(points: ArrayLike<number>, x: number): number | null {
  for (let at = 0; at + 1 < points.length; at += 2) {
    const [x0 = Number.NaN, y0 = Number.NaN] = [points[at], points[at + 1]];
    if (x0 === x && Number.isFinite(y0)) return y0;
    const [x1 = Number.NaN, y1 = Number.NaN] = [points[at + 2], points[at + 3]];
    if (!(x0 < x && x < x1)) continue;
    const y = y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    return Number.isFinite(y) ? y : null;
  }
  return null;
}

/**
 * The lines that keep a point at their end, with where it is. One that is smoothed or goes in steps
 * has none: between two points it does not go straight.
 */
export function lineTips(models: LineTipModels): LineTip[] {
  const tips: LineTip[] = [];
  models.eachSeriesByType("line", (series) => {
    if (series.get("showSymbol") === false || series.get("smooth") || series.get("step")) return;
    // Its points are not joined: there is no line to go at the tip of.
    if (series.get(STEMS) === true) return;
    if (series.getBaseAxis().dim !== "x") return;
    const data = series.getData();
    const points = data.getLayout("points");
    if (!points || data.count() < 2) return;
    for (let index = data.count() - 1; index > 0; index -= 1) {
      const [x = Number.NaN, y = Number.NaN] = [points[index * 2], points[index * 2 + 1]];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const area = series.coordinateSystem.getArea();
      tips.push({
        points,
        end: { x, y },
        style: data.getItemVisual(index, "style"),
        edge: { from: area.x, to: area.x + area.width },
      });
      return;
    }
  });
  return tips;
}

/**
 * Brings the library's own points at once. It brings each one in later than the line passes by it:
 * whoever takes away the point of the tip before that would leave the line without any.
 */
export function bringPoints(models: LineTipModels): void {
  models.eachSeriesByType("line", (series) =>
    series.getData().eachItemGraphicEl((point) => point.stopAnimation(undefined, true)),
  );
}

const BOUNCE_MS = durationScale.pop;
/** The curve brakes so much that the last pixel takes long: from here on, it has arrived. */
const ARRIVED = 1;

/**
 * How far the library has uncovered the line of a plot that starts at `from`. It is read from its
 * drawing: a clock of its own would start a frame later, and the point would trail behind the line.
 */
function uncovered(drawing: Drawing, from: number): (() => number) | null {
  let nearest: { readonly x?: number; readonly width?: number } | null = null;
  const away = (x = Number.POSITIVE_INFINITY) => Math.abs(x - from);
  for (const { type, parent } of drawing.storage.getDisplayList()) {
    const shape = type === "ec-polyline" ? parent?.getClipPath()?.shape : undefined;
    if (shape && away(shape.x) < away(nearest?.x)) nearest = shape;
  }
  const found = nearest;
  return found && (() => (found.x ?? Number.NaN) + (found.width ?? Number.NaN));
}

/**
 * Draws the tips over the chart while its lines are uncovered, at the edge of what is seen of
 * them. It returns how to take them away.
 */
export function leadLines(
  drawing: Drawing,
  tips: readonly LineTip[],
  motion: { readonly duration: number; readonly easing: string },
  onArrive: () => void,
): () => void {
  let left = tips.length;
  const dots = tips.map(({ points, end, style, edge }) => {
    const point = dot(chartScale.endPointRadius, style);
    const edgeNow = uncovered(drawing, edge.from);
    point.attr({ x: edge.from, y: end.y, ignore: true });
    drawing.add(point);
    let arrived = false;
    const arrive = () => {
      if (arrived) return;
      arrived = true;
      point.stopAnimation();
      point.attr({ ...end, ignore: false });
      point
        .animate("", false)
        .when(BOUNCE_MS * 0.55, { scaleX: 1.2, scaleY: 1.2 }, "cubicOut")
        .when(BOUNCE_MS, { scaleX: 1, scaleY: 1 }, "cubicInOut")
        // The library brings the real point in its own time, up to the end of the drawing. This one
        // stays until then, and goes: two points on top of each other have a thicker edge.
        .when(BOUNCE_MS + motion.duration, { scaleX: 1, scaleY: 1 })
        .done(() => drawing.remove(point))
        .start();
      left -= 1;
      if (left === 0) onArrive();
    };
    // The line may end before the chart does: the point stops at the end of its line.
    point.animateTo(
      { x: edge.to },
      {
        duration: motion.duration,
        easing: cssEasing(motion.easing),
        during: () => {
          const now = edgeNow?.();
          if (now !== undefined && Number.isFinite(now)) point.x = now;
          if (point.x >= end.x - ARRIVED) {
            arrive();
            return;
          }
          const y = heightAt(points, point.x);
          point.attr(y === null ? { ignore: true } : { y, ignore: false });
        },
        done: arrive,
      },
    );
    return point;
  });
  return () => {
    for (const point of dots) {
      point.stopAnimation();
      drawing.remove(point);
    }
  };
}
