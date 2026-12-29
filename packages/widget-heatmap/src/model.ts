/**
 * What the heat map draws, read from the result: one cell per row, at the crossing of its column
 * and its row, which come out in the order they appear. A row without a numeric value leaves its
 * cell empty and is counted in `skipped`. If a crossing arrives twice the first one holds and the
 * rest are counted in `repeated`: a measure that may be an average is not added up. Past the cap of
 * columns or rows, those that follow are not drawn and are counted; a row that only crosses hidden
 * columns (or the other way round) takes no place: no empty row is left in the drawing.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { toNumber } from "@mixto/widgets-kit/numbers";
import { cell, partKey, slotColumn } from "@mixto/widgets-kit/parts";
import type { ScaleFrom } from "./options";

export interface Cell {
  /** The place of its column and of its row in `xs` and in `ys`. */
  readonly x: number;
  readonly y: number;
  readonly value: number;
  /**
   * The row of `main.rows` that draws it (ADR 0205): the first one that arrived at that crossing.
   */
  readonly row: number;
}

export interface HeatmapModel {
  readonly xColumn: WidgetColumn | undefined;
  readonly yColumn: WidgetColumn | undefined;
  readonly valueColumn: WidgetColumn | undefined;
  /** The values of each dimension, in the order they appear. */
  readonly xs: readonly unknown[];
  readonly ys: readonly unknown[];
  readonly cells: readonly Cell[];
  /** The ends of the color scale; `null` without cells. */
  readonly min: number | null;
  readonly max: number | null;
  /** Rows without a numeric value. */
  readonly skipped: number;
  /** Rows of a crossing that had already arrived. */
  readonly repeated: number;
  /** Columns and rows that went past the cap and are not drawn. */
  readonly hiddenColumns: number;
  readonly hiddenRows: number;
}

/** An axis: its values in order, the place of each one and those that did not fit. */
class Axis {
  readonly list: unknown[] = [];
  private readonly at = new Map<string, number>();
  private readonly cut = new Set<string>();
  constructor(private readonly room: number) {}

  /**
   * The place this value has or would have; -1 if it is new and no longer fits. It does not add it.
   */
  peek(value: unknown): number {
    const found = this.at.get(partKey(value));
    if (found !== undefined) return found;
    return this.list.length < this.room ? this.list.length : -1;
  }

  /** Adds it, if new, at the place `peek` gave. */
  take(value: unknown): void {
    const key = partKey(value);
    if (this.at.has(key)) return;
    this.at.set(key, this.list.length);
    this.list.push(value);
  }

  /** Notes it as one that did not fit. */
  drop(value: unknown): void {
    this.cut.add(partKey(value));
  }

  /** How many did not fit and did not take a place afterwards. */
  hidden(): number {
    return [...this.cut].filter((key) => !this.at.has(key)).length;
  }
}

export function readHeatmap(
  main: WidgetResult,
  scaleFrom: ScaleFrom,
  maxColumns: number,
  maxRows: number,
): HeatmapModel {
  const x = slotColumn(main, "x");
  const y = slotColumn(main, "y");
  const value = slotColumn(main, "value");
  const columns = new Axis(Math.floor(maxColumns));
  const lines = new Axis(Math.floor(maxRows));
  const taken = new Set<string>();
  const cells: Cell[] = [];
  let skipped = 0;
  let repeated = 0;
  for (const [index, row] of main.rows.entries()) {
    // A column or a row takes a place only with a cell drawn in it: if its crossing falls outside
    // the cap of the other axis, it does not take up a place that would be left empty.
    const atX = columns.peek(cell(row, x));
    const atY = lines.peek(cell(row, y));
    if (atX < 0) columns.drop(cell(row, x));
    if (atY < 0) lines.drop(cell(row, y));
    if (atX < 0 || atY < 0) continue;
    columns.take(cell(row, x));
    lines.take(cell(row, y));
    const number = toNumber(cell(row, value));
    if (number === null) {
      skipped += 1;
      continue;
    }
    const key = `${atX}:${atY}`;
    if (taken.has(key)) {
      repeated += 1;
      continue;
    }
    taken.add(key);
    cells.push({ x: atX, y: atY, value: number, row: index });
  }
  const values = cells.map((one) => one.value);
  const lowest = values.length === 0 ? null : values.reduce((a, b) => Math.min(a, b));
  const highest = values.length === 0 ? null : values.reduce((a, b) => Math.max(a, b));
  return {
    xColumn: x.column,
    yColumn: y.column,
    valueColumn: value.column,
    xs: columns.list,
    ys: lines.list,
    cells,
    // From zero only if zero stays inside or below: with everything negative, zero is the top end.
    min: lowest === null ? null : scaleFrom === "zero" ? Math.min(0, lowest) : lowest,
    max: highest === null ? null : scaleFrom === "zero" ? Math.max(0, highest) : highest,
    skipped,
    repeated,
    hiddenColumns: columns.hidden(),
    hiddenRows: lines.hidden(),
  };
}
