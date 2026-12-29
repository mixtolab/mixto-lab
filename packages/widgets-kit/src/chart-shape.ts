/**
 * The shape with which the chart layer writes the values of a column (`valueFormat`, ADR 0164 and
 * 0194). A chart's option writes no value: it says the shape, and the layer writes with the single
 * function. The shape is that of the column with what the person chose on top (`ValueForm`), the
 * same rule `writers.value` uses to write a figure in HTML.
 */
import { type FormatOverride, resolveFormat, type ValueFormat } from "@mixto/core/format";
import type { WidgetColumn } from "@mixto/widgets";
import type { ValueForm } from "./choices";
import { ABBREVIATE_FROM } from "./numbers";

/** The shape of a column with a change on top; `null` if the column has no shape (text). */
export function shapeOf(
  column: WidgetColumn | undefined,
  override: FormatOverride = {},
): ValueFormat | null {
  return column ? resolveFormat(column, override) : null;
}

/**
 * The shape of the values of a measure in a chart. With `abbreviate: "auto"` it is abbreviated when
 * the largest value, in absolute, reaches a million: like the figure of an indicator. Abbreviated
 * and without chosen decimals, it does not carry those of the column: they are those of the whole
 * number, not of the million.
 */
export function chartShape(
  column: WidgetColumn | undefined,
  form: ValueForm,
  largest: number,
): ValueFormat | null {
  const compact =
    form.abbreviate === "always" ||
    (form.abbreviate === "auto" && Math.abs(largest) >= ABBREVIATE_FROM);
  return shapeOf(column, {
    ...(form.format === "auto" ? {} : { kind: form.format }),
    ...(form.decimals === null ? (compact ? { decimals: null } : {}) : { decimals: form.decimals }),
    compact,
  });
}

/** The largest value in absolute of a list, or 0 if it is empty. */
export function largestOf(values: readonly number[]): number {
  return values.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
}
