/**
 * How the map takes its room (ADR 0396): the names, the columns, what each row comes to, and how
 * tall everything is. Its colors are drawn behind a table that is split the same way, so each
 * height is that of a class of the table, counted in the space unit of the theme.
 */
import { nameNeeds } from "@mixto/widgets-kit/named-columns";
import {
  endsWith,
  LONG_NAMES,
  type PlotHead,
  type PlotRoom,
  type PlotSplit,
  splitOf,
} from "@mixto/widgets-kit/plot-columns";
import type { HeatmapOptions } from "./options";
import type { Reading } from "./read";
import type { Heads, Sayer } from "./say";

/** The heights a row of cells can have, from the tallest. */
const ROWS = [
  { units: 10, row: "h-10" },
  { units: 9, row: "h-9" },
  { units: 8, row: "h-8" },
  { units: 7, row: "h-7" },
  { units: 6, row: "h-6" },
] as const;
/** The one of the drawing: what there is when nothing says how much room is left. */
const USUAL = ROWS[2];
/** When not even the lowest fits, the rows scroll: then they are as tall as they are read best. */
const SCROLLING = ROWS[3];

const HEADS = {
  none: { units: 2, row: "h-2" },
  one: { units: 6, row: "h-6" },
  two: { units: 10, row: "h-10" },
  three: { units: 13, row: "h-13" },
} as const;
export const BARS = { units: 16, label: 4, row: "h-16" } as const;
export const APART = { units: 2, row: "h-2" } as const;

/** From how wide the cell is there is room for a bar beside the total of each row. */
const WITH_BARS = 480;
const LONG_BARS = 720;
/** Between the last column and what the rows come to. */
export const GAP = 8;
/** Between the longest bar of a row and its figure. */
const BAR_AIR = 10;
/** What a figure leaves free in its cell, at both sides. */
const CELL_AIR = 8;
const HEAD_AIR = 8;
/** One of every so many names, when not all of them fit. */
const EVERY = [1, 2, 3, 5, 6, 10, 12, 15, 20, 30] as const;
/** Names as short as those of the months: with some of them the others are known. */
const SHORT = 40;

export interface Layout {
  readonly width: number;
  /** In pixels: where the columns start and end, and how wide each one is. */
  readonly start: number;
  readonly end: number;
  readonly each: number;
  readonly names: PlotSplit["names"] | "w-card";
  readonly after: string;
  readonly rowClass: string;
  readonly headClass: string;
  /** In pixels of the drawing: how tall a row is, where the cells start and where everything ends. */
  readonly row: number;
  readonly head: number;
  readonly top: number;
  readonly foot: number;
  readonly height: number;
  readonly rowNames: boolean;
  readonly columnNames: boolean;
  /** Under the map there is one more row, with what each column comes to. */
  readonly footed: boolean;
  /** How a figure of that row is written; `null`, it does not fit in all of them. */
  readonly footWay: ((value: number) => string) | null;
  /** The room of the bars over the columns; 0, there are none. */
  readonly bars: number;
  readonly label: number;
  readonly heads: readonly PlotHead[];
  /** What each column is called and how wide that is, when its head may not be all there. */
  readonly called: readonly { readonly text: string; readonly wide: number }[] | null;
  readonly breaks: boolean;
  readonly corner: string | null;
  /** How a value is written in its cell; `null`, it does not fit in all of them. */
  readonly way: ((value: number) => string) | null;
  /** The same for what a row comes to, which has a column of its own. */
  readonly sumWay: ((value: number) => string) | null;
  readonly byRow: boolean;
  readonly byColumn: boolean;
  /** How long the longest bar of a row can be. */
  readonly barRoom: number;
  readonly scrolls: boolean;
}

/** The heads that fit, in one line, in several or only some of them. */
function headsIn(
  { heads }: Heads,
  each: number,
  isText: boolean,
  widthOf: PlotRoom["widthOf"],
): { heads: readonly PlotHead[]; breaks: boolean; size: keyof typeof HEADS } {
  const widest = Math.max(0, ...heads.map(({ text }) => widthOf(text)));
  const only = (head: PlotHead) => ({
    text: head.text,
    year: head.year,
    under: head.under,
    full: head.full,
  });
  const unders = heads.some(({ under }) => under !== undefined);
  const years = heads.some(({ year }) => year !== undefined);
  if (widest + HEAD_AIR / 2 <= each) {
    const overs = heads.map(({ over }) => over ?? "");
    const over =
      overs.some((text) => text !== "") && overs.every((text) => widthOf(text) + 4 <= each);
    return {
      heads: over ? heads : heads.map(only),
      breaks: false,
      size: over || unders || years ? "two" : "one",
    };
  }
  if (isText) {
    if (heads.every(({ text }) => nameNeeds(text, each, widthOf) <= each)) {
      return { heads, breaks: true, size: "three" };
    }
    // Of a list, each one says something the others do not: it is cut before it is left out.
    if (widest > SHORT) return { heads, breaks: false, size: "one" };
  }
  const every = EVERY.find((step) => each * step >= widest + HEAD_AIR) ?? heads.length;
  return {
    heads: heads.map((head, at) =>
      at % every === 0
        ? { ...only(head), loose: true }
        : { text: "", full: head.full, ...(unders ? { under: "" } : {}) },
    ),
    breaks: false,
    size: unders || years ? "two" : "one",
  };
}

export function layoutOf({
  reading,
  chosen,
  say,
  heads,
  room,
  space,
  height,
}: {
  reading: Reading;
  chosen: HeatmapOptions;
  say: Sayer;
  heads: Heads;
  room: PlotRoom;
  /** The space unit of the theme, in pixels. */
  space: number;
  /** How tall the room for the map is; `null`, it is not known. */
  height: number | null;
}): Layout {
  const { widthOf, width, inset } = room;
  const { rows, columns, cells, whole, kind } = reading;
  const count = Math.max(1, columns.length);
  const adds = kind === "total";
  const barred = adds && chosen.showBars;
  const rowNames = chosen.names === "both" || chosen.names === "rows";
  const columnNames = chosen.names === "both" || chosen.names === "columns";
  const known = (lines: Reading["rows"]) =>
    lines.flatMap(({ figure }) => (figure === null ? [] : [figure]));
  const [rowSums, columnSums] = [known(rows), known(columns)];
  // A single row, or a single column, comes to what its only cell already says.
  const byRow =
    (chosen.sums === "both" || chosen.sums === "rows") && rowSums.length > 0 && count > 1;
  const byColumn =
    (chosen.sums === "both" || chosen.sums === "columns") &&
    columnSums.length > 0 &&
    rows.length > 1;
  const called = !barred && byColumn ? [...say.rows, say.figure] : say.rows;
  const split = rowNames
    ? splitOf(room, called, { left: null, right: null }, 0, LONG_NAMES)
    : { names: "w-card" as const, start: inset };

  const widest = (values: readonly number[], write: (value: number) => string) =>
    values.reduce((most, value) => Math.max(most, widthOf(write(value))), 0);
  const usual = (width - split.start - inset) / (count + 1);
  const sumsWide = widest(rowSums, say.sum);
  const bar = !barred || width < WITH_BARS ? 0 : width >= LONG_BARS ? 88 : 48;
  const headed = columnNames ? widthOf(say.figure) + CELL_AIR / 2 : 0;
  const needed = adds
    ? GAP + Math.max(sumsWide + (bar === 0 ? 0 : bar + BAR_AIR), headed)
    : GAP + Math.max(usual, widest(rowSums, say.forms[0] ?? say.amount) + CELL_AIR, headed);
  const ends = byRow ? endsWith(room, needed + inset) : { after: "w-card", end: inset };
  const end = ends.end;
  const each = Math.max(1, (width - split.start - end) / count);

  const values = cells.map(({ value }) => value);
  const inCells = adds ? values : [...values, ...(byColumn ? columnSums : [])];
  const way =
    chosen.figures === "none"
      ? null
      : (say.forms.find((form) => widest(inCells, form) + CELL_AIR <= each) ?? null);
  const sumRoom = end - inset - GAP;
  const sums = whole === null ? rowSums : [...rowSums, whole];
  const sumWay = adds
    ? say.sum
    : ((way && widest(sums, way) + CELL_AIR <= sumRoom ? way : null) ??
      say.forms.find((form) => widest(sums, form) + CELL_AIR <= sumRoom) ??
      null);

  const footWay = adds
    ? (say.forms.find((form) => widest(columnSums, form) + CELL_AIR <= each) ?? null)
    : way;
  const said = headsIn(heads, each, reading.xColumn?.type === "text", widthOf);
  const head = HEADS[columnNames ? said.size : "none"];
  const bars = barred && byColumn ? BARS.units : 0;
  // A row with only its name would say that there is nothing: what does not fit is in the card.
  const footed = byColumn && !barred && (!adds || footWay !== null);
  const extra = footed ? 1 : 0;
  const around = bars + head.units + extra * APART.units;
  const fits = ({ units }: (typeof ROWS)[number]) =>
    (around + units * (rows.length + extra)) * space <= (height ?? 0);
  const found = height === null || height === 0 ? USUAL : ROWS.find(fits);
  const step = found ?? SCROLLING;
  const row = step.units * space;
  const top = (bars + head.units) * space;
  const foot = top + rows.length * row + (extra ? APART.units * space : 0);
  return {
    width,
    start: split.start,
    end,
    each,
    names: split.names,
    after: ends.after ?? "w-card",
    rowClass: step.row,
    headClass: head.row,
    rowNames,
    columnNames,
    footed,
    footWay,
    row,
    head: head.units * space,
    top,
    foot,
    height: foot + extra * row,
    bars: bars * space,
    label: bars === 0 ? 0 : BARS.label * space,
    heads: said.heads,
    called:
      columnNames && said.heads.some(({ loose }) => loose === true)
        ? heads.heads.map(({ text }) => ({ text, wide: widthOf(text) }))
        : null,
    breaks: said.breaks,
    corner: heads.corner,
    way,
    sumWay,
    byRow,
    byColumn,
    barRoom: adds && byRow && bar > 0 ? end - inset - GAP - BAR_AIR - sumsWide : 0,
    scrolls: found === undefined,
  };
}

/** What is pointed at: a cell, a whole column or a whole row. */
export interface Spot {
  readonly x: number | null;
  readonly y: number | null;
}

/** What there is at a place of the drawing; `null`, nothing that says something. */
export function spotAt(
  { start, end, width, each, row, top, foot, height }: Layout,
  reading: Reading,
  place: { readonly across: number; readonly down: number },
): Spot | null {
  const { across, down } = place;
  const inside = (at: number, count: number) => (at >= 0 && at < count ? at : null);
  const x = inside(Math.floor((across - start) / each), reading.columns.length);
  const y = inside(Math.floor((down - top) / row), reading.rows.length);
  if (x !== null && y !== null) return reading.at(x, y) === undefined ? null : { x, y };
  if (y !== null) return across < start || across > width - end ? { x: null, y } : null;
  // A day that did not come has nothing to be said of it.
  if (x === null || reading.columns[x]?.high == null) return null;
  return down < top || (down >= foot && down <= height) ? { x, y: null } : null;
}
