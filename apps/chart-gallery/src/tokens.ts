/**
 * Los tokens de gráficos que usan las dos candidatas, derivados del tema guardado. El tema de F0
 * solo trae `chart1` a `chart6` como colores propios de gráficos; los de ejes, grilla, aviso y
 * escala continua salen de otros tokens del mismo tema. La tarea 24 define los definitivos.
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
  /** Extremos de la escala continua, de menor a mayor. */
  sequential: [string, string];
  /** El tema no trae letra de gráfico: se usa la de la interfaz. */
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
