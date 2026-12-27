/**
 * La opción del gráfico de las barras al 100 %, armada con lo que leyó el modelo. Cada serie es un
 * tramo de la misma pila y su dato es su valor: la capa dibuja cada barra hasta el 100 % y la
 * etiqueta dice la parte del tramo en su barra (`shareStack` y `labelShows`, ADR 0204); el aviso
 * dice el valor. Solo dice datos y disposición; los colores, la letra y cómo se escribe cada valor
 * los pone la capa (ADR 0194). Un tramo que dibuja una sola fila la declara (`row`, ADR 0205).
 */
import type { ChartOption } from "@mixto/charts";
import type { ValueFormat } from "@mixto/core/format";
import { chartShape, largestOf } from "@mixto/widgets-kit/chart-shape";
import { DEFAULT_FORM } from "@mixto/widgets-kit/choices";
import type { PercentBarsModel } from "./model";
import type { Orientation } from "./options";

/** Las marcas del eje, sin decimales: 0 %, 25 %, ... 100 %. */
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
    // De arriba abajo en el orden en que llegan, como se leen.
    yAxis: horizontal ? { ...categoryAxis, inverse: true } : valueAxis,
    series: model.series.map((series, index) => {
      // El valor, en el aviso, con la forma de su columna y abreviado si lo mayor pasa del millón.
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
