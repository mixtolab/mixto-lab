/**
 * What a column says of its value when it is drawn against another one: how much it changed, or how
 * much of its goal it is. Its rows say that figure and not the value, so the total, the subtotals,
 * the order, the search and the filter of the column are about it too (ADR 0400).
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import {
  goalProgress,
  pointChange,
  relativeChange,
  toNumber,
  type Writers,
} from "@mixto/widgets-kit/numbers";
import type { ColumnOptions } from "./options";
import { combineOf, combineRows } from "./rows";

export interface Said {
  /** The figure, as a fraction (a change between percentages, in points); `null` if there is none. */
  readonly figure: (value: unknown, other: unknown) => number | null;
  /** That figure as its cell writes it. */
  readonly text: (value: unknown, other: unknown) => string;
}

/** `null`: the column says its value. */
export function saidOf(
  own: ColumnOptions,
  column: WidgetColumn,
  against: WidgetColumn | undefined,
  form: Parameters<Writers["change"]>[1],
  write: Writers,
  written: (value: unknown) => string,
): Said | null {
  const comparable = write.comparable(column, against);
  const base = (other: unknown) => (comparable ? toNumber(other) : null);
  if (own.display === "change") {
    const change = write.isPercent(column, form) ? pointChange : relativeChange;
    return {
      figure: (value, other) => change(toNumber(value), base(other)),
      text: (value, other) =>
        write.change(column, form, value, other, against, own.decimals ?? undefined).text,
    };
  }
  if (own.display !== "progress") return null;
  const figure = (value: unknown, other: unknown) =>
    goalProgress(toNumber(value), own.against === null ? (own.full ?? 1) : base(other));
  return {
    figure,
    text: (value, other) => {
      const progress = figure(value, other);
      return progress === null ? written(value) : write.progress(progress).text;
    },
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
  own.against !== null || own.display === "change" || !ADDED.has(agg);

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
  rows: {
    readonly all: readonly (readonly unknown[])[];
    readonly among: Uint32Array | null;
    readonly mask: Uint8Array | null;
  } | null,
): unknown {
  const at = result.columns.findIndex(({ name }) => name === other.column.name);
  if (row !== null && at >= 0) return row[at];
  if (rows === null || other.column.masked) return undefined;
  const own = other.column.agg;
  const how = combineOf(own === "value" ? (result.columns[at]?.agg ?? agg) : own, own);
  return how === null ? undefined : combineRows(rows.all, other.at, how, rows.among, rows.mask);
}
