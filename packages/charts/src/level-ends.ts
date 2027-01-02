/**
 * The ends of the lines of a plot with columns (ADR 0339). A line is level from the edge of the box
 * to its first point, and from its last one to the other edge if it gets to the last column. On
 * that first stretch each line says its name (`leadName`), where nothing crosses it. There it is also
 * said where the values begin: the line of zero, with its name like any other, if zero is inside
 * the plot; and in words if they begin somewhere else, because a value alone at the bottom does not
 * say what it is.
 */
import type { PlotColumns } from "./columns";
import { LEAD_NAME, STEMS } from "./declared";
import { type Drawing, type Loose, level, under, words } from "./lib";

/** Between a line and its name. */
const NAME_GAP = 6;
/** From one line of text to the next, of its size. */
const LEADING = 1.3;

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

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface ValueAxis {
  readonly scale: { getExtent(): readonly number[] };
  getViewLabels(): readonly {
    readonly formattedLabel: string;
    readonly tick: { readonly value: number };
  }[];
  toGlobalCoord(at: number): number;
  dataToCoord(value: number): number;
}

/** What is used of the library's chart. */
export interface ColumnsChart {
  getModel(): {
    get(key: string): unknown;
    eachSeriesByType(type: "line", each: (series: LineSeries) => void): void;
    getComponent(type: "yAxis"): { readonly axis?: ValueAxis } | null | undefined;
    getComponent(
      type: "grid",
    ): { readonly coordinateSystem?: { getRect(): Box } } | null | undefined;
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
  /** The color of its line; `null`, the one of what is only a reference. */
  readonly stroke: unknown;
}

/** Where the values begin: at a zero that is inside the plot, or somewhere else. */
type Beginning =
  | { readonly zero: true; readonly y: number; readonly text: string }
  | {
      readonly zero: false;
      readonly text: string;
      /** What is said before and after the value, for when one line is not enough. */
      readonly around: readonly string[];
      /** The value, which always goes whole. */
      readonly value: string;
    };

/** What has to be said of where the values begin; at zero, nothing. */
function beginningOf(axis: ValueAxis | undefined, begins: string): Beginning | null {
  const [low = 0, high = 0] = axis?.scale.getExtent() ?? [];
  if (!axis || low === 0) return null;
  const zero = low < 0 && high >= 0;
  const at = zero ? 0 : low;
  const text = axis.getViewLabels().find(({ tick }) => tick.value === at)?.formattedLabel;
  if (text === undefined || text === "") return null;
  return zero
    ? { zero, y: axis.toGlobalCoord(axis.dataToCoord(at)), text }
    : {
        zero,
        text: begins.replace("{value}", () => text),
        around: begins.split("{value}").map((words) => words.trim()),
        value: text,
      };
}

/** Those words in as many lines as they need to fit in that width. */
function inLines(words: string, width: number, widthOf: (text: string) => number): string[] {
  const lines: string[] = [];
  for (const word of words.split(/\s+/)) {
    const last = lines.at(-1);
    if (last !== undefined && widthOf(`${last} ${word}`) <= width) {
      lines[lines.length - 1] = `${last} ${word}`;
    } else {
      lines.push(word);
    }
  }
  return lines;
}

const finite = (value: number | undefined): value is number =>
  value !== undefined && Number.isFinite(value);

/**
 * The stretches of the lines as they are drawn right now, also while they move. With a scale before
 * the first column the lines start there. An end that the axis leaves out is not drawn.
 */
function readLines(
  chart: ColumnsChart,
  { start, scale, within: inside }: PlotColumns,
  plot: Box,
): { stretches: Stretch[]; names: LeadName[] } {
  const stretches: Stretch[] = [];
  const names: LeadName[] = [];
  const width = plot.x + plot.width;
  const within = (y: number) => y >= plot.y - 1 && y <= plot.y + plot.height + 1;
  chart.getModel().eachSeriesByType("line", (series) => {
    if (series.get(STEMS) === true) return;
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
    add(0, scale || inside ? start : 0);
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
  /** The color of what is written as a reference, and the one of the line of an axis. */
  readonly quiet: string;
  readonly rule: string;
  readonly widthOf: (text: string) => number;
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
    const model = chart.getModel();
    const height = chart.getHeight();
    const plot = model.getComponent("grid")?.coordinateSystem?.getRect();
    if (!plot) return;
    const { stretches, names } = readLines(chart, columns, plot);
    const beginning =
      columns.begins === undefined
        ? null
        : beginningOf(model.getComponent("yAxis")?.axis, columns.begins);
    const now = JSON.stringify([
      columns,
      stretches,
      names,
      height,
      plot,
      beginning,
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
    const written = {
      x: columns.inset,
      width: Math.max(0, columns.start - columns.inset - NAME_GAP),
      stroke: look.ground,
      fontFamily: look.font.family,
      fontSize: look.font.size,
    };
    // Beside a scale it is already said: only the line of zero is missing.
    const said = columns.scale === true ? null : beginning;
    const named = said?.zero ? [...names, { text: said.text, y: said.y, stroke: null }] : names;
    if (beginning?.zero) {
      const { y } = beginning;
      const from = columns.scale || columns.within ? columns.start : 0;
      pieces.push(level({ from, to: plot.x + plot.width, y }, { stroke: look.rule }, 1));
    }
    // At the very bottom goes where the values begin, if it is not zero.
    let taken = 0;
    if (said && !said.zero) {
      const [first = [], ...after] = said.around.map((words) =>
        words === "" ? [] : inLines(words, written.width, look.widthOf),
      );
      const all =
        look.widthOf(said.text) > written.width
          ? [...first, said.value, ...after.flat()]
          : [said.text];
      const text = all.join("\n");
      const lines = all.length;
      const lineHeight = look.font.size * LEADING;
      taken = lines * lineHeight + NAME_GAP;
      const y = height - lines * lineHeight;
      pieces.push(words(text, { ...written, y, lineHeight, fill: look.quiet }));
    }
    const places = namePlaces(named, look.font.size, height - taken);
    named.forEach(({ text, stroke }, index) => {
      const fill = stroke === null ? look.quiet : look.ink(stroke);
      pieces.push(words(text, { ...written, y: places[index] ?? 0, fill }));
    });
    for (const piece of pieces) drawing.add(piece);
  };
  return { sync, clear };
}
