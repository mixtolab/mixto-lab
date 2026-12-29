/**
 * The donut chart option, built with what the model read. It only says data and layout: colors,
 * font and how each value is written are set by the layer (ADR 0194).
 */
import type { ChartOption } from "@mixto/charts";
import type { ValueFormat } from "@mixto/core/format";
import type { DonutModel } from "./model";
import type { Shape } from "./options";

/** The hole and the outer edge, as a share of the shorter side of the drawing. */
export const RADIUS: Readonly<Record<Shape, readonly [string, string]>> = {
  donut: ["66%", "88%"],
  pie: ["0%", "85%"],
};

export function donutOption(
  model: DonutModel,
  names: readonly string[],
  seriesName: string,
  shape: Shape,
  valueFormat: ValueFormat | null,
): ChartOption {
  return {
    tooltip: { trigger: "item" },
    series: [
      {
        type: "pie",
        name: seriesName,
        radius: [...RADIUS[shape]],
        label: { show: false },
        ...(valueFormat ? { valueFormat } : {}),
        // Each part of a single row declares it (ADR 0205); «Otros» has no row and is not chosen.
        data: model.slices.map((slice, index) => ({
          name: names[index] ?? "",
          value: slice.value,
          ...(slice.row === null ? {} : { row: slice.row }),
        })),
      },
    ],
  };
}
