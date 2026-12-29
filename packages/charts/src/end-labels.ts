/**
 * The value a line writes at its end needs room to the right of the plot, which the library does
 * not leave. The room is what that text measures, in its own letter. A text that would take more
 * than a share of the chart is not written at all: half a figure reads as another figure.
 */
import { chartScale } from "@mixto/core";

export interface EndLabelMeasures {
  /** The width of the chart. */
  readonly width: number;
  /** The right margin of a chart that writes nothing at the end of its lines. */
  readonly margin: number;
  /** How wide a text is in the letter of the labels. */
  readonly widthOf: (text: string) => number;
}

// Aliases and not interfaces: the library takes any object with text keys.
type EndLabel = { readonly endLabel?: { readonly show: boolean; readonly distance: number } };
export type EndLabels = {
  readonly grid: { readonly right: number };
  readonly series: readonly EndLabel[];
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasValue = (value: unknown) =>
  value !== null && value !== undefined && value !== "" && value !== "-";

/** What the line writes at its end: its formatter, over its last point that has a value. */
function endText(endLabel: Readonly<Record<string, unknown>>, data: unknown): string | null {
  const format = endLabel.formatter;
  if (typeof format !== "function" || !Array.isArray(data)) return null;
  for (let index = data.length - 1; index >= 0; index -= 1) {
    const item: unknown = data[index];
    const value = isRecord(item) ? item.value : item;
    if (Array.isArray(value) ? !value.every(hasValue) : !hasValue(value)) continue;
    return String(format({ value, data: item, dataIndex: index }));
  }
  return null;
}

/**
 * What is added to the option of a drawn chart, or `null` if none of its lines writes a value at
 * its end. It works both ways: a chart made wider writes again what did not fit.
 */
export function endLabels(
  option: Readonly<Record<string, unknown>>,
  { width, margin, widthOf }: EndLabelMeasures,
): EndLabels | null {
  const series: readonly unknown[] = Array.isArray(option.series) ? option.series : [];
  const limit = width * chartScale.endLabelShare;
  let right = margin;
  let any = false;
  const patched = series.map((one): EndLabel => {
    if (!isRecord(one) || !isRecord(one.endLabel) || one.endLabel.show !== true) return {};
    any = true;
    const text = endText(one.endLabel, one.data);
    const needed =
      text === null
        ? Number.POSITIVE_INFINITY
        : chartScale.endLabelGap + Math.ceil(widthOf(text)) + chartScale.markGap;
    const fits = needed <= limit;
    if (fits) right = Math.max(right, needed);
    return { endLabel: { show: fits, distance: chartScale.endLabelGap } };
  });
  return any ? { grid: { right }, series: patched } : null;
}
