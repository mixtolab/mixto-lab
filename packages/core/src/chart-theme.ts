/**
 * The colors a chart is drawn with, out of a resolved theme. It goes apart from the document of the
 * theme because whoever only looks at a page downloads it, and the document brings its checks.
 */
import type { ThemeColorToken, ThemeMode, ThemeTokens } from "./theme";
import { componentColors } from "./theme-scales";

/** Categorical palette: series without order among themselves. */
export const CHART_CATEGORICAL_TOKENS = [
  "chart1",
  "chart2",
  "chart3",
  "chart4",
  "chart5",
  "chart6",
] as const;

/** Sequential palette: from little to a lot. */
export const CHART_SEQUENTIAL_TOKENS = [
  "chartSequential1",
  "chartSequential2",
  "chartSequential3",
  "chartSequential4",
  "chartSequential5",
] as const;

/** Diverging palette: from one end to the other through a neutral center (the 3). */
export const CHART_DIVERGING_TOKENS = [
  "chartDiverging1",
  "chartDiverging2",
  "chartDiverging3",
  "chartDiverging4",
  "chartDiverging5",
] as const;

/** Axes, grid and tooltip of a chart. */
export const CHART_CHROME_TOKENS = [
  "chartAxis",
  "chartAxisLabel",
  "chartGrid",
  "chartTooltip",
  "chartTooltipForeground",
  "chartTooltipBorder",
] as const;

/**
 * What a chart is drawn on: its canvas takes the background and the font of that surface, and with
 * that background it builds the outlines and fills that have to blend with it. A loose chart goes
 * on the page; a widget's, on its cell, which is a card.
 */
export const CHART_SURFACES = {
  page: { background: "background", text: "foreground" },
  card: { background: componentColors.card, text: componentColors.cardForeground },
} as const satisfies Record<string, { background: ThemeColorToken; text: ThemeColorToken }>;
export type ChartSurface = keyof typeof CHART_SURFACES;

/**
 * The theme of a chart in one mode: already resolved values, because the chart library does not read
 * CSS.
 */
export interface ChartTheme {
  categorical: string[];
  sequential: string[];
  diverging: string[];
  /** The colors of what is over and under zero, when a chart says it with color (ADR 0311). */
  trend: { up: string; down: string };
  background: string;
  text: string;
  axis: string;
  axisLabel: string;
  grid: string;
  tooltip: { background: string; text: string; border: string };
  font: { family: string; size: number };
  /**
   * The theme's space unit, in pixels: the margin between the drawing and the edge of the canvas.
   */
  space: number;
}

export function chartTheme(
  tokens: ThemeTokens,
  mode: ThemeMode,
  surface: ChartSurface = "page",
): ChartTheme {
  const colors = tokens[mode];
  const on = CHART_SURFACES[surface];
  return {
    categorical: CHART_CATEGORICAL_TOKENS.map((t) => colors[t]),
    sequential: CHART_SEQUENTIAL_TOKENS.map((t) => colors[t]),
    diverging: CHART_DIVERGING_TOKENS.map((t) => colors[t]),
    trend: { up: colors.trendUp, down: colors.trendDown },
    background: colors[on.background],
    text: colors[on.text],
    axis: colors.chartAxis,
    axisLabel: colors.chartAxisLabel,
    grid: colors.chartGrid,
    tooltip: {
      background: colors.chartTooltip,
      text: colors.chartTooltipForeground,
      border: colors.chartTooltipBorder,
    },
    font: { family: tokens.chartFont, size: tokens.chartFontSize },
    space: tokens.spacingUnit,
  };
}
