/**
 * How a curved line is drawn (ADR 0335). Between two points it leaves one and arrives at the other
 * level, so it never goes over or under both, and the stretch depends only on those two. The
 * library levels the inner points but not the first and the last of each piece: in a stack where one
 * part has a gap, the fill above it was cut in pieces the line below did not have, and it came off
 * it. Drawn here, the bottom of a fill is always the line under it, with gaps or without them.
 */

interface Pen {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void;
  closePath(): void;
}

type Points = ArrayLike<number>;

interface CurveShape {
  readonly points: Points;
  readonly stackedOnPoints?: Points | undefined;
  readonly smooth?: number | undefined;
  readonly smoothMonotone?: string | undefined;
  readonly connectNulls?: boolean | undefined;
}

interface Piece {
  readonly type: string;
  readonly shape: CurveShape;
  buildPath(pen: Pen, shape: CurveShape): void;
  dirtyShape(): void;
}

/** What is used of the library's model and of its drawing. */
export interface CurveModels<Series> {
  eachSeriesByType(type: "line", each: (series: Series) => void): void;
}
export interface CurveViews<Series> {
  getViewOfSeriesModel(series: Series): {
    readonly group: { traverse(each: (piece: Piece) => void): void };
  };
}

const xOf = (points: Points, at: number) => points[at * 2] ?? Number.NaN;
const yOf = (points: Points, at: number) => points[at * 2 + 1] ?? Number.NaN;
const isGap = (points: Points, at: number) =>
  Number.isNaN(xOf(points, at)) || Number.isNaN(yOf(points, at));

/** From the point `from` to the point `to`, in either direction; the pen is already on the first. */
function follow(pen: Pen, points: Points, from: number, to: number, bend: number): void {
  const step = from <= to ? 1 : -1;
  for (let at = from; at !== to; at += step) {
    const [x, y] = [xOf(points, at), yOf(points, at)];
    const [nextX, nextY] = [xOf(points, at + step), yOf(points, at + step)];
    const reach = (nextX - x) * bend;
    pen.bezierCurveTo(x + reach, y, nextX - reach, nextY, nextX, nextY);
  }
}

/** The line, or its fill down to what it is stacked on: one piece between each two gaps. */
export function drawCurve(pen: Pen, shape: CurveShape): void {
  const { points, stackedOnPoints: floor, smooth: bend = 0 } = shape;
  const count = points.length / 2;
  let from = 0;
  while (from < count) {
    if (isGap(points, from)) {
      from += 1;
      continue;
    }
    let to = from;
    while (to + 1 < count && !isGap(points, to + 1)) to += 1;
    pen.moveTo(xOf(points, from), yOf(points, from));
    follow(pen, points, from, to, bend);
    if (floor) {
      pen.lineTo(xOf(floor, to), yOf(floor, to));
      follow(pen, floor, to, from, bend);
      pen.closePath();
    }
    from = to + 1;
  }
}

const isLine = ({ type }: Piece) => type === "ec-polyline" || type === "ec-polygon";
/** Along the category axis, which is the only curve the layer draws; joining gaps, the library's. */
const isCurve = ({ smooth = 0, smoothMonotone, connectNulls }: CurveShape) =>
  smooth > 0 && smoothMonotone === "x" && connectNulls !== true;

/** Gives the curved lines, and their fills, the stroke of this file. */
export function curveLines<Series>(models: CurveModels<Series>, views: CurveViews<Series>): void {
  models.eachSeriesByType("line", (series) => {
    views.getViewOfSeriesModel(series).group.traverse((piece) => {
      if (!isLine(piece) || Object.hasOwn(piece, "buildPath")) return;
      const before = piece.buildPath;
      piece.buildPath = (pen, shape) =>
        isCurve(shape) ? drawCurve(pen, shape) : before.call(piece, pen, shape);
      piece.dirtyShape();
    });
  });
}
