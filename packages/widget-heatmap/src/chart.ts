/**
 * The heat map chart option, built with what the model read. It only says data and layout: the
 * scale colors, the font and how each value is written are set by the layer (ADR 0194). Each cell
 * declares its row (`row`, ADR 0205).
 */
import type { ChartOption } from "@mixto/charts";
import type { ValueFormat } from "@mixto/core/format";
import type { HeatmapModel } from "./model";

/** What the heat map writes with its own text, already written by the component. */
export interface HeatmapTexts {
  readonly xs: readonly string[];
  readonly ys: readonly string[];
  readonly seriesName: string;
}

/**
 * What the theme says about space (`ChartTheme.space` and `font.size`, in pixels). The scale goes
 * on top, one unit from the edge, as thick as the font and with its two ends written one unit from
 * the bar (the layer writes them, ADR 0194); the grid starts one unit below. The column labels go
 * at the bottom: there is none on top, so the scale does not step on them however long they are or
 * however narrow the canvas is, without having to guess how much they measure. The other grid
 * margins are set by the layer with the same unit (ADR 0194).
 */
export interface HeatmapRoom {
  readonly space: number;
  readonly letter: number;
}

/** The room the scale takes over the grid when it is shown: edge, scale and air. */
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
      // Without the library's factory padding: the scale box is the bar and its ends.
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
