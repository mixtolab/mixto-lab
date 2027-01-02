/**
 * What a column says of its value when it is drawn against another one: how much it changed, or how
 * much of its goal it is. Its rows say that figure and not the value, so the total, the subtotals,
 * the order, the search and the filter of the column are about it too (ADR 0400).
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import {
  comparedValue,
  goalProgress,
  pointChange,
  relativeChange,
  toNumber,
  type Writers,
} from "@mixto/widgets-kit/numbers";
import type { ColumnOptions } from "./options";
import { combineOf, combineRows } from "./rows";

/** A change ready to draw: as it ends up written, so its color says the same as its text. */
export interface Written {
  /** `null`: there is nothing to compare with. */
  readonly change: number | null;
  readonly text: string;
}

export interface Said {
  /** The figure, as a fraction (a change between percentages, in points); `null` if there is none. */
  readonly figure: (value: unknown, other: unknown) => number | null;
  /** That figure as its cell writes it. */
  readonly text: (value: unknown, other: unknown) => string;
  /** The figure again from itself: the middle one of many is of no row. */
  readonly again: (figure: number) => string;
}

/** What tells how much something changed. */
export interface Moved extends Said {
  readonly written: (value: unknown, other: unknown) => Written;
  /** What it is in: percent, points, or what the figures themselves are in. */
  readonly unit: "percent" | "points" | "difference";
  /** How much there is between both, besides its part; `null` if the change already says it. */
  readonly by: ((value: unknown, other: unknown) => string | null) | null;
}

type Form = Parameters<Writers["change"]>[1];

/** How a column says a change, as whoever builds the page chose it. */
export function movedOf(
  own: ColumnOptions,
  column: WidgetColumn,
  against: WidgetColumn | undefined,
  form: Form,
  write: Writers,
  decimals?: number | undefined,
): Moved {
  const percent = write.isPercent(column, form);
  const base = (other: unknown) => (write.comparable(column, against) ? toNumber(other) : null);
  const sign = write.value(column, form, true);
  const between = (value: unknown, other: unknown) => {
    const [now, before] = [toNumber(value), base(other)];
    return now === null || before === null ? null : now - before;
  };
  if (own.changeAs === "difference" && !percent) {
    const none = sign(0);
    const figure = between;
    const written = (value: unknown, other: unknown): Written => {
      const change = figure(value, other);
      const text = sign(change);
      // What is written as nothing is nothing, and its color too.
      return { change: change !== null && text === none ? 0 : change, text };
    };
    return {
      unit: "difference",
      by: null,
      figure,
      written,
      text: (value, other) => written(value, other).text,
      again: sign,
    };
  }
  const points = percent && own.changeAs !== "percent";
  // A share can also be said to have grown by a part of what it was: then it is read as a number.
  const asked: Form = percent && !points ? { ...form, format: "number" } : form;
  const change = points ? pointChange : relativeChange;
  const written = (value: unknown, other: unknown): Written =>
    write.change(column, asked, value, other, against, decimals);
  return {
    unit: points ? "points" : "percent",
    by: percent
      ? null
      : (value, other) => {
          const change = between(value, other);
          return change === null ? null : sign(change);
        },
    figure: (value, other) => change(toNumber(value), base(other)),
    written,
    text: (value, other) => written(value, other).text,
    again: (figure) =>
      points
        ? write.change(column, asked, figure / 100, 0, column, decimals).text
        : write.change(column, asked, 1 + figure, 1, column, decimals).text,
  };
}

/** How much of its goal a value is. */
export function progressOf(
  own: ColumnOptions,
  column: WidgetColumn,
  against: WidgetColumn | undefined,
  write: Writers,
  written: (value: unknown) => string,
): Said {
  const comparable = write.comparable(column, against);
  const figure = (value: unknown, other: unknown) =>
    goalProgress(
      toNumber(value),
      own.against === null ? (own.full ?? 1) : comparable ? toNumber(other) : null,
    );
  return {
    figure,
    text: (value, other) => {
      const progress = figure(value, other);
      return progress === null ? written(value) : write.progress(progress).text;
    },
    again: (progress) => write.progress(progress).text,
  };
}

/** What only adds up: of several rows it says how much there is, and not how much of one. */
const ADDED: ReadonlySet<WidgetColumn["agg"]> = new Set([
  "sum",
  "count",
  "count_rows",
  "count_distinct",
]);

/**
 * Whether a total says that figure. A fixed goal is the one of a row: what several of them add up
 * to is not a part of it, and is written as it is.
 */
export const isSaidOfAll = (own: ColumnOptions, agg: WidgetColumn["agg"]): boolean =>
  own.against !== null || own.display !== "progress" || !ADDED.has(agg);

/** The rows a total is of, to work out from them what it did not bring; `null`: not all are here. */
export type TotalOf = {
  readonly all: readonly (readonly unknown[])[];
  readonly among: Uint32Array | null;
  readonly mask: Uint8Array | null;
} | null;

/**
 * The total of the measure a column is compared with, to say the figure of the total: the one that
 * came with it or, if it did not, that of its rows while they are all here. `undefined`: there is no
 * way to know it.
 */
export function otherTotal(
  result: WidgetResult,
  /** The row of that total; `null` if it is of some of its rows only, and is worked out from them. */
  row: readonly unknown[] | null,
  other: { readonly column: WidgetColumn; readonly at: number },
  agg: WidgetColumn["agg"],
  rows: TotalOf,
): unknown {
  const at = result.columns.findIndex(({ name }) => name === other.column.name);
  if (row !== null && at >= 0) return row[at];
  if (rows === null || other.column.masked) return undefined;
  const own = other.column.agg;
  const how = combineOf(own === "value" ? (result.columns[at]?.agg ?? agg) : own, own);
  return how === null ? undefined : combineRows(rows.all, other.at, how, rows.among, rows.mask);
}

/**
 * What a total was worth in the other period. Of all the rows, only what the source says of it: the
 * ones that were there then and are not now are in no row, and adding up those that are here would
 * leave them out. Of some of them, theirs. `undefined`: there is no way to know it.
 */
export function totalBefore(
  result: WidgetResult,
  /** The place of that total in `result`; `null` if it is of some of the rows only. */
  place: number | null,
  col: {
    readonly column: WidgetColumn;
    readonly previous: ((index: number) => unknown) | null;
  },
  agg: WidgetColumn["agg"],
  rows: TotalOf,
): unknown {
  if (col.previous === null) return undefined;
  if (place !== null) return comparedValue(result, place, col.column.name);
  if (rows === null || col.column.masked) return undefined;
  const how = combineOf(agg, col.column.agg);
  if (how === null) return undefined;
  const before = Array.from(rows.all, (_, index) => [col.previous?.(index)]);
  return combineRows(before, 0, how, rows.among, rows.mask);
}
