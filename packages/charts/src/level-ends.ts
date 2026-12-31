/**
 * The ends of the lines of a plot with columns (ADR 0335). A line is level from the edge of the box
 * to its first point, and from its last one to the other edge if it gets to the last column. On
 * that first stretch each line says its name (`leadName`), where nothing crosses it.
 */
import { PLOT_TOP, type PlotColumns } from "./columns";
import { LEAD_NAME } from "./declared";
import { type Drawing, type Loose, level, under, words } from "./lib";

/** Between a line and its name. */
const NAME_GAP = 6;

type Style = Readonly<Record<string, unknown>>;

/** A piece of the drawing of a line: its stroke or its fill. */
interface LinePiece {
  readonly type: string;
  readonly style: Style;
  readonly z: number;
  readonly shape: {
    readonly points: ArrayLike<number>;
    readonly stackedOnPoints?: ArrayLike<number>;
  };
  readonly parent?: {
    getClipPath(): { readonly shape: { readonly x?: number; readonly width?: number } } | undefined;
  };
}

interface LineSeries {
  readonly seriesIndex: number;
  get(key: string): unknown;
}

/** What is used of the library's chart. */
export interface ColumnsChart {
  getModel(): {
    get(key: string): unknown;
    eachSeriesByType(type: "line", each: (series: LineSeries) => void): void;
    getComponent(
      type: "yAxis",
    ):
      | { readonly axis?: { readonly scale: { getExtent(): readonly number[] } } }
      | null
      | undefined;
  };
  getViewOfSeriesModel(series: LineSeries): {
    readonly group: { traverse(each: (piece: LinePiece) => void): void };
  };
  getWidth(): number;
  getHeight(): number;
}

/** A stretch without slope, from `from` to `to`, with its fill down to `floor` if it has one. */
interface Stretch {
  readonly from: number;
  readonly to: number;
  readonly y: number;
  readonly stroke: Style;
  readonly z: number;
  readonly fill: { readonly floor: number; readonly style: Style } | null;
}

interface LeadName {
  readonly text: string;
  readonly y: number;
  readonly stroke: unknown;
}

const finite = (value: number | undefined): value is number =>
  value !== undefined && Number.isFinite(value);

/**
 * The stretches of the lines as they are drawn right now, also while they move. With a scale before
 * the first column the lines start there. An end that the axis leaves out is not drawn.
 */
function readLines(
  chart: ColumnsChart,
  { start, scale }: PlotColumns,
): { stretches: Stretch[]; names: LeadName[] } {
  const stretches: Stretch[] = [];
  const names: LeadName[] = [];
  const width = chart.getWidth();
  const height = chart.getHeight();
  const within = (y: number) => y >= PLOT_TOP - 1 && y <= height + 1;
  chart.getModel().eachSeriesByType("line", (series) => {
    let line: LinePiece | null = null;
    let area: LinePiece | null = null;
    chart.getViewOfSeriesModel(series).group.traverse((piece) => {
      if (piece.type === "ec-polyline") line = piece;
      if (piece.type === "ec-polygon") area = piece;
    });
    const drawn = line as LinePiece | null;
    if (!drawn) return;
    const { points } = drawn.shape;
    const floors = (area as LinePiece | null)?.shape.stackedOnPoints;
    const add = (at: number, edge: number) => {
      const [x, y] = [points[at], points[at + 1]];
      if (!finite(x) || !finite(y) || x === edge || !within(y)) return;
      const floor = floors?.[at + 1];
      stretches.push({
        from: Math.min(x, edge),
        to: Math.max(x, edge),
        y,
        stroke: drawn.style,
        z: drawn.z,
        fill: finite(floor) && area ? { floor, style: (area as LinePiece).style } : null,
      });
    };
    add(0, scale ? start : 0);
    // The line is uncovered from left to right: its end is not there until it gets to it.
    const clip = drawn.parent?.getClipPath()?.shape;
    const seen = clip ? (clip.x ?? 0) + (clip.width ?? 0) : width;
    const last = points.length - 2;
    if (last >= 0 && seen >= (points[last] ?? 0)) add(last, width);
    const name = series.get(LEAD_NAME);
    const y = points[1];
    if (typeof name === "string" && name !== "" && finite(y) && within(y)) {
      names.push({ text: name, y, stroke: drawn.style.stroke });
    }
  });
  return { stretches, names };
}

/**
 * Where the names go: the one of the line on top over it, and the one of the other under its own,
 * so they never meet. Without room under it, both go over.
 */
export function namePlaces(
  lines: readonly { readonly y: number }[],
  size: number,
  height: number,
): number[] {
  const order = lines.map((_, index) => index).sort((a, b) => yOf(lines, a) - yOf(lines, b));
  const places = lines.map(() => 0);
  let floor = height;
  for (const [rank, index] of [...order.entries()].reverse()) {
    const y = yOf(lines, index);
    const over = Math.min(y - NAME_GAP - size, floor - size);
    const below = y + NAME_GAP;
    const place = rank > 0 && below + size <= height && below + size <= floor ? below : over;
    places[index] = Math.max(0, place);
    floor = place;
  }
  return places;
}

const yOf = (lines: readonly { readonly y: number }[], index: number) => lines[index]?.y ?? 0;

export interface ColumnsLook {
  readonly font: { readonly family: string; readonly size: number };
  /** The color of a line as a letter. */
  readonly ink: (stroke: unknown) => string;
  readonly ground: string;
}

/**
 * Keeps the level ends of the lines and their names next to what the library draws. `sync` is
 * called on each frame: nothing is touched if nothing moved.
 */
export function levelEnds(chart: ColumnsChart, drawing: Drawing) {
  let pieces: Loose[] = [];
  let before = "";
  const clear = () => {
    for (const piece of pieces) drawing.remove(piece);
    pieces = [];
    before = "";
  };
  const sync = (columns: PlotColumns | null, look: ColumnsLook) => {
    if (!columns) {
      if (pieces.length > 0) clear();
      return;
    }
    const { stretches, names } = readLines(chart, columns);
    const height = chart.getHeight();
    const startsAtZero = chart.getModel().getComponent("yAxis")?.axis?.scale.getExtent()[0] === 0;
    const now = JSON.stringify([
      columns,
      stretches,
      names,
      height,
      startsAtZero,
      look.font,
      look.ground,
    ]);
    if (now === before) return;
    clear();
    before = now;
    for (const { from, to, y, stroke, z, fill } of stretches) {
      if (fill) pieces.push(under({ from, to, y, floor: fill.floor }, fill.style, z));
      pieces.push(level({ from, to, y }, stroke, z));
    }
    // At the very bottom goes the value the plot starts at, if it is not zero.
    const taken = startsAtZero ? 0 : look.font.size + NAME_GAP;
    const places = namePlaces(names, look.font.size, height - taken);
    names.forEach(({ text, stroke }, index) => {
      pieces.push(
        words(text, {
          x: columns.inset,
          y: places[index] ?? 0,
          width: Math.max(0, columns.start - columns.inset - NAME_GAP),
          fill: look.ink(stroke),
          stroke: look.ground,
          fontFamily: look.font.family,
          fontSize: look.font.size,
        }),
      );
    });
    for (const piece of pieces) drawing.add(piece);
  };
  return { sync, clear };
}
