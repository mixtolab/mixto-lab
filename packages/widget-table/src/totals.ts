/**
 * Where the total of everything comes from (ADR 0191 and 0403): the shape the page asks for, what the
 * source says of the whole when adding up the rows would not give it, or the sum of the rows when it
 * does. What cannot be added up and nobody asked for has no total: none is made up.
 */
import type { WidgetColumn, WidgetData, WidgetResult } from "@mixto/widgets";
import { comparedValue } from "@mixto/widgets-kit/numbers";
import { combineRows, isNumeric } from "./rows";

/** The name of the total in `data.extra` and in `data.wholes`. */
export const TOTALS = "totals";

/** What gives the same added up row by row as all at once: every one falls in a single row. */
const ADDS: ReadonlySet<WidgetColumn["agg"]> = new Set(["sum", "count", "count_rows"]);

/** The total of the columns that are the sum of their rows, as if the source had said it. */
function sumsOf(main: WidgetResult): WidgetResult | undefined {
  // Without all the rows it would be the total of those that fit.
  const whole = main.restRow !== null || main.rowsBeforeLimit <= main.rows.length;
  if (main.truncated || !whole || main.rows.length === 0) return undefined;
  const found = main.columns.flatMap((column, at) => {
    const adds = column.role === "measure" && ADDS.has(column.agg) && !column.masked;
    const total = adds && isNumeric(column) ? combineRows(main.rows, at, "sum", null, null) : null;
    return total === null || total === undefined ? [] : [{ column, total }];
  });
  if (found.length === 0) return undefined;
  const columns = found.map(({ column }) => column);
  const names = columns.map(({ name }) => name);
  const { comparison } = main;
  return {
    columns,
    rows: [found.map(({ total }) => total)],
    slots: { values: names },
    restRow: null,
    rowsBeforeLimit: 1,
    truncated: false,
    ...(comparison === undefined || "failed" in comparison
      ? {}
      : {
          comparison: {
            ...comparison,
            measures: names,
            values: [
              names.map((name) => {
                const before = main.rows.map((_, index) => [comparedValue(main, index, name)]);
                return combineRows(before, 0, "sum", null, null) ?? null;
              }),
            ],
          },
        }),
  };
}

/** The total of all the rows; `undefined`: nobody knows it, and its row is not drawn. */
export function totalsOf(data: WidgetData | null): WidgetResult | undefined {
  if (data === null) return undefined;
  const asked = data.extra[TOTALS];
  if (asked !== undefined) return asked;
  const whole = data.wholes?.[TOTALS];
  // `null`: it was asked and could not be known. What the rows add up to would hide it.
  if (whole !== undefined) return whole ?? undefined;
  return sumsOf(data.main);
}
