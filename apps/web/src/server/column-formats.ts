/**
 * The setting of each column of a result, from those of its dataset. It is read on drawing a page
 * (`page-data.ts`) and, in the thread of the shapes, on checking it before publishing
 * (`page-references.ts`): that is why it lives apart.
 */
import type { ShapedResult, ShapeRequest } from "@mixto/query";
import type { ColumnSettings } from "./query-run";

/** The aggregations whose result is still what the column was: a sum of amounts is an amount. */
const KEEPS_MEANING = new Set(["sum", "avg", "min", "max"]);

/**
 * The setting of each output column of a shape that keeps the meaning of the dataset column it
 * comes from (ADR 0166, «Format (task 8)»): the column itself (without grouping, in a grouping or
 * in `keep`), a sum, an average, a minimum or a maximum of it, and the running total of one of
 * those. A count, a share or a ratio do not keep it: without a setting, the type rules. The label
 * travels with the same rule (ADR 0193): the sum of «Ventas» is called «Ventas», and a count is
 * left without a label. A formula carries the currency or unit given by the columns it uses
 * (`ShapedColumn.magnitude`, ADR 0274), and nothing else: none lends it its label or its decimals.
 */
export function columnFormats(
  request: ShapeRequest,
  settings: readonly ColumnSettings[],
  columns: ShapedResult["columns"] = [],
): Map<string, ColumnSettings> {
  const byName = new Map(settings.map((s) => [s.name, s]));
  const out = new Map<string, ColumnSettings>();
  const inherit = (name: string, from: string, source: ReadonlyMap<string, ColumnSettings>) => {
    const found = source.get(from);
    if (found !== undefined) out.set(name, { ...found, name });
  };
  const shape = request.shape;
  if (shape?.groupBy === undefined && shape?.measures === undefined) {
    // Without grouping or aggregating, the result columns are the dataset's.
    for (const [name, found] of byName) out.set(name, found);
  }
  for (const field of [...(shape?.groupBy ?? []), ...(request.keep ?? [])]) {
    inherit(field, field, byName);
  }
  for (const measure of shape?.measures ?? []) {
    if (measure.agg !== "count_rows" && KEEPS_MEANING.has(measure.agg)) {
      inherit(measure.name, measure.field, byName);
    }
  }
  for (const { name, magnitude } of columns) {
    if (magnitude === undefined) continue;
    const money = magnitude.kind === "currency";
    out.set(name, {
      name,
      label: null,
      format: money ? "currency" : "number",
      decimals: null,
      currency: money ? magnitude.name : null,
      unit: money ? null : magnitude.name,
    });
  }
  for (const calculated of shape?.calculated ?? []) {
    if (calculated.op === "cumulative") inherit(calculated.name, calculated.field, out);
  }
  return out;
}
