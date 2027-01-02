/**
 * What a column of a table brings, drawn small over it (ADR 0359): how its numbers or its dates are
 * spread, or which values repeat the most. It comes out of the rows that were read and of nothing
 * else: whoever shows it says when they are not all of them.
 */
import type { DatasetColumnType } from "@mixto/core";
import {
  isLess,
  type PieceEdge,
  type PieceRules,
  type PieceUnit,
  piecesOf,
  placeOf,
} from "./column-pieces";
import type { Cells } from "./table-rows";

export type ColumnSketch =
  /** Something with an order: how many rows fall in each piece from the lowest to the highest. */
  | {
      readonly kind: "range";
      /** As the source delivers them, to be written like any other value. */
      readonly min: unknown;
      readonly max: unknown;
      readonly bars: readonly number[];
      readonly unit: PieceUnit;
      /** Where each bar starts, and where the last one ends. */
      readonly edges: readonly PieceEdge[];
      readonly end: PieceEdge | null;
      readonly empty: number;
    }
  /** Names: the ones that repeat the most, and how many different ones there are. */
  | {
      readonly kind: "values";
      readonly top: readonly { readonly value: string; readonly count: number }[];
      readonly distinct: number;
      readonly filled: number;
      readonly empty: number;
    }
  /** Nothing to draw: no value, or a type that has neither order nor names. */
  | { readonly kind: "none"; readonly empty: number };

/** A column drawn, and in which of its bars each row is. */
export interface SketchedColumn {
  readonly sketch: ColumnSketch;
  readonly places: Uint8Array;
}

/** The row is in no bar: it has no value, or one that is not drawn. */
export const NO_BAR = 255;
/** How many names are drawn. Each one is a bar that can be touched. */
export const SKETCH_VALUES = 12;

const ORDERED: ReadonlySet<DatasetColumnType> = new Set([
  "integer",
  "decimal",
  "float",
  "date",
  "datetime",
  "time",
]);

/** `rows`: how many there are; `cells`: what the column brings in each one. */
export function sketchColumn(
  rows: number,
  cells: Cells,
  type: DatasetColumnType,
  rules: PieceRules = {},
): SketchedColumn {
  if (ORDERED.has(type)) return rangeOf(rows, cells, type, rules);
  if (type === "text" || type === "boolean") return valuesOf(rows, cells);
  let empty = 0;
  for (let at = 0; at < rows; at += 1) if (isEmpty(cells(at))) empty += 1;
  return nothing(rows, empty);
}

export const sketchOf = (...of: Parameters<typeof sketchColumn>): ColumnSketch =>
  sketchColumn(...of).sketch;

const isEmpty = (value: unknown): boolean => value === null || value === undefined;

/** How many bars it has. */
export const barsIn = (sketch: ColumnSketch): number =>
  sketch.kind === "range" ? sketch.bars.length : sketch.kind === "values" ? sketch.top.length : 0;

export const nothing = (rows: number, empty: number): SketchedColumn => ({
  sketch: { kind: "none", empty },
  places: new Uint8Array(rows).fill(NO_BAR),
});

function rangeOf(
  rows: number,
  cells: Cells,
  type: DatasetColumnType,
  rules: PieceRules,
): SketchedColumn {
  const order = new Float64Array(rows);
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  let min: unknown = null;
  let max: unknown = null;
  let empty = 0;
  for (let at = 0; at < rows; at += 1) {
    const value = cells(at);
    const place = placeOf(value, type);
    order[at] = place ?? Number.NaN;
    if (place === null) {
      empty += 1;
      continue;
    }
    if (place < low || (place === low && isLess(value, min))) {
      low = place;
      min = value;
    }
    if (place > high || (place === high && isLess(max, value))) {
      high = place;
      max = value;
    }
  }
  const cut = min === null ? null : piecesOf(type, [low, min], high, rules);
  if (cut === null) return nothing(rows, empty);
  const bars = new Array<number>(cut.edges.length).fill(0);
  const places = new Uint8Array(rows).fill(NO_BAR);
  order.forEach((place, at) => {
    if (Number.isNaN(place)) return;
    const bar = cut.of(place, cells(at));
    places[at] = bar;
    bars[bar] = (bars[bar] ?? 0) + 1;
  });
  const { unit, edges, end } = cut;
  return { sketch: { kind: "range", min, max, bars, unit, edges, end, empty }, places };
}

function valuesOf(rows: number, cells: Cells): SketchedColumn {
  const counts = new Map<string, number>();
  let empty = 0;
  for (let at = 0; at < rows; at += 1) {
    const value = cells(at);
    if (isEmpty(value)) {
      empty += 1;
      continue;
    }
    const text = String(value);
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  if (counts.size === 0) return nothing(rows, empty);
  const top = [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, SKETCH_VALUES)
    .map(([value, count]) => ({ value, count }));
  const bars = new Map(top.map(({ value }, at) => [value, at]));
  const places = new Uint8Array(rows).fill(NO_BAR);
  for (let at = 0; at < rows; at += 1) {
    const value = cells(at);
    if (!isEmpty(value)) places[at] = bars.get(String(value)) ?? NO_BAR;
  }
  return {
    sketch: { kind: "values", top, distinct: counts.size, filled: rows - empty, empty },
    places,
  };
}

/** Whether its values go from a lowest one to a highest one. */
export const spreads = (type: DatasetColumnType): boolean =>
  !["text", "boolean", "json", "binary"].includes(type);

/** The two ends of a range as they are said together: what they are in goes once, at the end. */
export function rangeEnds(from: string, to: string): { from: string; to: string } {
  const unit = /\D+$/u.exec(to)?.[0] ?? "";
  return { from: unit !== "" && from.endsWith(unit) ? from.slice(0, -unit.length) : from, to };
}
