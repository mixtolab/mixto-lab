/**
 * The chart tokens the two candidates use, derived from the saved theme. The F0 theme only brings
 * `chart1` to `chart6` as colors of its own for charts; those of axes, grid, tooltip and continuous
 * scale come from other tokens of the same theme. Task 24 defines the final ones.
 */
import type { ThemeTokens } from "@mixto/core";
import { toHex } from "./colors";

export type Mode = "light" | "dark";

export interface ChartTokens {
  background: string;
  surface: string;
  text: string;
  mutedText: string;
  axis: string;
  grid: string;
  tooltipBackground: string;
  tooltipText: string;
  tooltipBorder: string;
  focus: string;
  categorical: string[];
  /** Ends of the continuous scale, from lowest to highest. */
  sequential: [string, string];
  /** The theme brings no chart font: that of the interface is used. */
  font: string;
  radius: number;
}

export function chartTokens(theme: ThemeTokens, mode: Mode): ChartTokens {
  const colors = theme[mode];
  return {
    background: toHex(colors.background),
    surface: toHex(colors.surface),
    text: toHex(colors.foreground),
    mutedText: toHex(colors.mutedForeground),
    axis: toHex(colors.mutedForeground),
    grid: toHex(colors.border),
    tooltipBackground: toHex(colors.surface),
    tooltipText: toHex(colors.surfaceForeground),
    tooltipBorder: toHex(colors.border),
    focus: toHex(colors.ring),
    categorical: [
      colors.chart1,
      colors.chart2,
      colors.chart3,
      colors.chart4,
      colors.chart5,
      colors.chart6,
    ].map(toHex),
    sequential: [toHex(colors.muted), toHex(colors.chart1)],
    font: theme.fontSans,
    radius: theme.radius,
  };
}
