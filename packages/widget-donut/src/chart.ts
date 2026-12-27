/**
 * La opción del gráfico de la dona, armada con lo que leyó el modelo. Solo dice datos y
 * disposición: los colores, la letra y cómo se escribe cada valor los pone la capa (ADR 0194).
 */
import type { ChartOption } from "@mixto/charts";
import type { ValueFormat } from "@mixto/core/format";
import type { DonutModel } from "./model";
import type { Shape } from "./options";

/** El hueco y el borde de fuera, en parte del lado menor del dibujo. */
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
        // Cada parte de una sola fila la declara (ADR 0205); «Otros» no tiene fila y no se elige.
        data: model.slices.map((slice, index) => ({
          name: names[index] ?? "",
          value: slice.value,
          ...(slice.row === null ? {} : { row: slice.row }),
        })),
      },
    ],
  };
}
