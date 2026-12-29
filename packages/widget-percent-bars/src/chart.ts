/**
 * The option of the 100 % bar chart, built with what the model read. Each series is a segment of
 * the same stack and its data is its value: the layer draws each bar up to 100 % and the label says
 * the segment's share of its bar (`shareStack` and `labelShows`, ADR 0204); the tooltip says the
 * value. It only says data and layout; colors, font and how each value is written are set by the
 * layer (ADR 0194). A segment drawn by a single row declares it (`row`, ADR 0205).
 */
import type { ChartOption } from "@mixto/charts";
import type { ValueFormat } from "@mixto/core/format";
import { chartShape, largestOf } from "@mixto/widgets-kit/chart-shape";
import { DEFAULT_FORM } from "@mixto/widgets-kit/choices";
import type { PercentBarsModel } from "./model";
import type { Orientation } from "./options";

/** The axis marks, without decimals: 0 %, 25 %, ... 100 %. */
export const AXIS_SHAPE: ValueFormat = {
  kind: "percent",
  decimals: 0,
  compact: false,
};
const STACK = "total";

export function percentBarsOption(
  model: PercentBarsModel,
  categories: readonly string[],
  seriesNames: readonly string[],
  orientation: Orientation,
  showLabels: boolean,
): ChartOption {
  const categoryAxis = { type: "category", data: [...categories] };
  const valueAxis = { type: "value", min: 0, max: 1, valueFormat: AXIS_SHAPE };
  const horizontal = orientation === "horizontal";
  return {
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
    xAxis: horizontal ? valueAxis : categoryAxis,
    // From top to bottom in the order they arrive, as they are read.
    yAxis: horizontal ? { ...categoryAxis, inverse: true } : valueAxis,
    series: model.series.map((series, index) => {
      // The value, in the tooltip, with the shape of its column and abbreviated if the largest goes
      // past a million.
      const shape = chartShape(series.column, DEFAULT_FORM, largestOf(series.values));
      return {
        type: "bar",
        name: seriesNames[index] ?? "",
        stack: STACK,
        shareStack: true,
        labelShows: "share",
        ...(shape ? { valueFormat: shape } : {}),
        label: { show: showLabels, position: "inside" },
        data: series.values.map((value, at) => {
          const row = series.rows[at];
          return row === null || row === undefined ? value : { value, row };
        }),
      };
    }),
  };
}
