/**
 * What the heat map draws, read from the result: one cell per row, at the crossing of its column
 * and its row. Rows and columns go in the order they arrive, from top to bottom and from left to
 * right. A row without a numeric value is a blank, which is told apart from a crossing that did not
 * come. If a crossing arrives twice the first one holds, and it is said: a measure that may be an
 * average is not added up.
 *
 * What a whole row or a whole column comes to is only worked out here when its calculation allows
 * it (`canGather`): a sum of sums is a sum, but the average of some averages is not that of all
 * their data. That one is asked for (`data.extra`), and without it nothing is said.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { canGather, canTotal, gather } from "@mixto/widgets-kit/columns";
import { evenDates, isDay } from "@mixto/widgets-kit/date-steps";
import { slotIndex, toNumber } from "@mixto/widgets-kit/numbers";
import { cell, partKey, slotColumn } from "@mixto/widgets-kit/parts";
import type { HeatmapOptions } from "./options";

export interface Cell {
  /** The place of its column and of its row, as they are drawn. */
  readonly x: number;
  readonly y: number;
  readonly value: number;
  /** The row of `main.rows` that draws it (ADR 0205): the first one that arrived there. */
  readonly row: number;
}

/** A whole row, or a whole column. */
export interface Line {
  readonly key: unknown;
  /** What it comes to; `null` if it is not known. */
  readonly figure: number | null;
  /** The average of its cells, when they are added: what each one of them is compared with. */
  readonly usual: number | null;
  readonly low: Cell | null;
  readonly high: Cell | null;
}

/** What a figure of several cells is: it says what it is called, and how it is drawn. */
export type FigureKind = "total" | "average" | "min" | "max" | "overall";

export interface Reading {
  readonly xColumn: WidgetColumn | undefined;
  readonly yColumn: WidgetColumn | undefined;
  readonly column: WidgetColumn | undefined;
  readonly columns: readonly Line[];
  readonly rows: readonly Line[];
  readonly cells: readonly Cell[];
  /** The crossings that arrived without a value. */
  readonly blanks: readonly { readonly x: number; readonly y: number }[];
  /** The cell of a crossing; `null`, it arrived without a value; `undefined`, it did not. */
  readonly at: (x: number, y: number) => Cell | null | undefined;
  readonly kind: FigureKind;
  /** The figure of everything. */
  readonly whole: number | null;
  readonly low: Cell | null;
  readonly high: Cell | null;
  readonly repeated: number;
  /** Columns and rows that went past the cap and are not drawn. */
  readonly hiddenColumns: number;
  readonly hiddenRows: number;
}

/** The names of the additional shapes, as the type declares them. */
export const ROWS = "rows";
export const COLUMNS = "columns";
export const WHOLE = "whole";

interface Came {
  readonly x: string;
  readonly y: string;
  readonly value: number | null;
  readonly row: number;
}

const KINDS: Partial<Record<NonNullable<WidgetColumn["agg"]>, FigureKind>> = {
  avg: "average",
  min: "min",
  max: "max",
};
const kindOf = (column: WidgetColumn | undefined): FigureKind =>
  canTotal(column) ? "total" : ((column?.agg && KINDS[column.agg]) ?? "overall");

/** Whether two columns are the same thing, calculated the same way. */
const isSame = (one: WidgetColumn | undefined, other: WidgetColumn | undefined): boolean =>
  one !== undefined &&
  other !== undefined &&
  one.agg === other.agg &&
  (one.label ?? one.name) === (other.label ?? other.name);

/**
 * What was asked for each value of a dimension, or for everything (`slot: null`). It is asked for
 * apart from the cells: if it is of another measure or by another dimension, it says nothing of them.
 */
function askedFor(
  result: WidgetResult | undefined,
  slot: "x" | "y" | null,
  main: WidgetResult,
): ReadonlyMap<string, number> {
  const asked = new Map<string, number>();
  if (!result) return asked;
  const value = slotColumn(result, "value");
  const fits = (name: string) =>
    isSame(slotColumn(result, name).column, slotColumn(main, name).column);
  if (!fits("value") || (slot !== null && !fits(slot))) return asked;
  const of = slot === null ? null : slotIndex(result, slot);
  for (const row of result.rows) {
    const number = toNumber(cell(row, value));
    const key = of === null ? "" : partKey(row[of]);
    if (number !== null && !asked.has(key)) asked.set(key, number);
  }
  return asked;
}

const lowest = (a: Cell | null, b: Cell) => (a === null || b.value < a.value ? b : a);
const highest = (a: Cell | null, b: Cell) => (a === null || b.value > a.value ? b : a);

/** The dates across, with those that did not come: a day without data is still a day. */
function withEvery(
  keys: ReadonlyMap<string, unknown>,
  column: WidgetColumn | undefined,
  most: number,
): ReadonlyMap<string, unknown> {
  const days = [...keys.values()];
  if (column?.type !== "date" || !days.every(isDay)) return keys;
  // Somebody who asked for the last one first wants it first.
  if (days.some((day, at) => at > 0 && day <= (days[at - 1] ?? ""))) return keys;
  const even = evenDates(days);
  if (!even || even.days.length > most) return keys;
  return new Map(even.days.map((day) => [partKey(day), day]));
}

export function readMap(
  main: WidgetResult,
  extra: Readonly<Record<string, WidgetResult>>,
  { maxColumns, maxRows, order }: Pick<HeatmapOptions, "maxColumns" | "maxRows" | "order">,
): Reading {
  const [x, y, value] = [slotColumn(main, "x"), slotColumn(main, "y"), slotColumn(main, "value")];
  const { column } = value;
  const [across, down] = [new Map<string, unknown>(), new Map<string, unknown>()];
  const came = new Map<string, Came>();
  let repeated = 0;
  for (const [index, row] of main.rows.entries()) {
    const [atX, atY] = [partKey(cell(row, x)), partKey(cell(row, y))];
    if (!across.has(atX)) across.set(atX, cell(row, x));
    if (!down.has(atY)) down.set(atY, cell(row, y));
    const number = toNumber(cell(row, value));
    const crossing = `${atX}\u0000${atY}`;
    const before = came.get(crossing);
    if (before && before.value !== null) {
      if (number !== null) repeated += 1;
      continue;
    }
    came.set(crossing, { x: atX, y: atY, value: number, row: index });
  }

  // Of a result that came cut, or of the first ones only, what is missing is not known.
  const whole = !main.truncated && main.rowsBeforeLimit <= main.rows.length;
  const gathers = canGather(column);
  const adds = canTotal(column) && whole;
  const all = [...came.values()];
  const figureOf = (own: readonly Came[], asked: number | undefined): number | null => {
    if (!gathers) return asked ?? null;
    if (!whole) return null;
    const values = own.map((one) => one.value);
    return toNumber(gather(column, values, { from: 0, to: values.length - 1 }));
  };
  const by = (side: "x" | "y") => {
    const lines = new Map<string, Came[]>();
    for (const one of all) lines.set(one[side], [...(lines.get(one[side]) ?? []), one]);
    return lines;
  };
  const [ofColumns, ofRows] = [by("x"), by("y")];
  const askedColumns = askedFor(extra[COLUMNS], "x", main);
  const askedRows = askedFor(extra[ROWS], "y", main);
  const rowFigures = new Map(
    [...down.keys()].map((key) => [key, figureOf(ofRows.get(key) ?? [], askedRows.get(key))]),
  );

  const firstColumns = [...withEvery(across, x.column, maxColumns)].slice(0, maxColumns);
  const shown = new Set(firstColumns.map(([key]) => key));
  const ordered =
    order === "given"
      ? [...down]
      : [...down].sort(([a], [b]) => {
          const [one, other] = [rowFigures.get(a) ?? null, rowFigures.get(b) ?? null];
          if (one === null || other === null) return Number(one === null) - Number(other === null);
          return other - one;
        });
  // A row that only crosses columns that are not drawn takes no place: it would be an empty one.
  const seen = ordered.filter(([key]) => ofRows.get(key)?.some((one) => shown.has(one.x)));
  const rowKeys = seen.slice(0, maxRows);
  const drawn = new Set(rowKeys.map(([key]) => key));
  // Nor a column that only crosses rows that are not drawn. A day keeps its place among the others.
  const columnKeys = firstColumns.filter(
    ([key]) => x.column?.type === "date" || ofColumns.get(key)?.some((one) => drawn.has(one.y)),
  );

  const [placeX, placeY] = [columnKeys, rowKeys].map(
    (keys) => new Map(keys.map(([key], at) => [key, at])),
  );
  const cells: Cell[] = [];
  const blanks: { x: number; y: number }[] = [];
  const grid = new Map<number, Cell | null>();
  const placed = (atX: number, atY: number) => atY * columnKeys.length + atX;
  for (const one of all) {
    const [atX, atY] = [placeX?.get(one.x), placeY?.get(one.y)];
    if (atX === undefined || atY === undefined) continue;
    const found = one.value === null ? null : { x: atX, y: atY, value: one.value, row: one.row };
    grid.set(placed(atX, atY), found);
    if (found) cells.push(found);
    else blanks.push({ x: atX, y: atY });
  }

  const lineOf = (
    keys: readonly (readonly [string, unknown])[],
    side: "x" | "y",
    own: ReadonlyMap<string, readonly Came[]>,
    figure: (key: string) => number | null,
  ) => {
    const ends = keys.map(() => ({ low: null as Cell | null, high: null as Cell | null }));
    for (const one of cells) {
      const end = ends[one[side]];
      if (!end) continue;
      end.low = lowest(end.low, one);
      end.high = highest(end.high, one);
    }
    return keys.map(([id, key], at): Line => {
      const known = (own.get(id) ?? []).flatMap((one) => (one.value === null ? [] : [one.value]));
      return {
        key,
        figure: figure(id),
        usual:
          adds && known.length > 0 ? known.reduce((sum, one) => sum + one, 0) / known.length : null,
        low: ends[at]?.low ?? null,
        high: ends[at]?.high ?? null,
      };
    });
  };
  return {
    xColumn: x.column,
    yColumn: y.column,
    column,
    columns: lineOf(columnKeys, "x", ofColumns, (key) =>
      figureOf(ofColumns.get(key) ?? [], askedColumns.get(key)),
    ),
    rows: lineOf(rowKeys, "y", ofRows, (key) => rowFigures.get(key) ?? null),
    cells,
    blanks,
    at: (atX, atY) => grid.get(placed(atX, atY)),
    kind: kindOf(column),
    whole: figureOf(all, askedFor(extra[WHOLE], null, main).get("")),
    low: cells.reduce(lowest, null as Cell | null),
    high: cells.reduce(highest, null as Cell | null),
    repeated,
    hiddenColumns: [...across.keys()].filter((key) => !shown.has(key)).length,
    hiddenRows: seen.length - rowKeys.length,
  };
}
