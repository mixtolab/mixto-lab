/**
 * La opción del gráfico del mapa de calor, armada con lo que leyó el modelo. Solo dice datos y
 * disposición: los colores de la escala, la letra y cómo se escribe cada valor los pone la capa
 * (ADR 0194). Cada celda declara su fila (`row`, ADR 0205).
 */
import type { ChartOption } from "@mixto/charts";
import type { ValueFormat } from "@mixto/core/format";
import type { HeatmapModel } from "./model";

/** Lo que el mapa de calor escribe con su propio texto, ya escrito por el componente. */
export interface HeatmapTexts {
  readonly xs: readonly string[];
  readonly ys: readonly string[];
  readonly seriesName: string;
}

/**
 * Lo que el tema dice del espacio (`ChartTheme.space` y `font.size`, en píxeles). La escala va
 * arriba, a una unidad del borde, tan gruesa como la letra y con sus dos puntas escritas a una
 * unidad de la barra (la capa las escribe, ADR 0194); la grilla empieza una unidad más abajo.
 * Abajo van los rótulos de las columnas: arriba no hay ninguno, así que la escala no los pisa
 * por largos que sean ni por angosto que sea el lienzo, sin tener que adivinar cuánto miden.
 * Los demás márgenes de la grilla los pone la capa con la misma unidad (ADR 0194).
 */
export interface HeatmapRoom {
  readonly space: number;
  readonly letter: number;
}

/** El lugar que la escala ocupa sobre la grilla cuando se muestra: borde, escala y aire. */
export function scaleRoom(room: HeatmapRoom): number {
  return 2 * room.space + room.letter;
}

export function heatmapOption(
  model: HeatmapModel,
  texts: HeatmapTexts,
  showValues: boolean,
  showScale: boolean,
  valueFormat: ValueFormat | null,
  room: HeatmapRoom,
): ChartOption {
  const shape = valueFormat ? { valueFormat } : {};
  return {
    tooltip: { trigger: "item" },
    ...(showScale ? { grid: { top: scaleRoom(room) } } : {}),
    xAxis: { type: "category", data: [...texts.xs] },
    yAxis: { type: "category", data: [...texts.ys] },
    visualMap: {
      min: model.min ?? 0,
      max: model.max ?? 0,
      show: showScale,
      orient: "horizontal",
      left: "center",
      top: room.space,
      // Sin el relleno de fábrica de la librería: la caja de la escala es la barra y sus puntas.
      padding: 0,
      itemWidth: room.letter,
      textGap: room.space,
      ...shape,
    },
    series: [
      {
        type: "heatmap",
        name: texts.seriesName,
        label: { show: showValues },
        ...shape,
        data: model.cells.map((cell) => ({ value: [cell.x, cell.y, cell.value], row: cell.row })),
      },
    ],
  };
}
