/**
 * Un tema de colores, letra y tamaño que no se parecen a nada: cada token distinto, también los
 * que siguen a otro, y ningún color repetido entre claro y oscuro. Así, algo pintado que no
 * venga del token del modo activo se ve.
 */
import {
  resolveTheme,
  THEME_COLOR_TOKENS,
  type ThemeColors,
  type ThemeMode,
  type ThemeTokens,
} from "@mixto/core";

/** Lejos del de fábrica (12), para que un tamaño que la librería ponga por su cuenta se vea. */
export const ABSURD_FONT_SIZE = 21;
export const ABSURD_FONT = "Absurda, cursive";

function paint(mode: ThemeMode): ThemeColors {
  const offset = mode === "light" ? 0 : THEME_COLOR_TOKENS.length;
  const hex = (n: number) => (n % 256).toString(16).padStart(2, "0");
  const colors = Object.fromEntries(
    THEME_COLOR_TOKENS.map((token, i) => {
      const n = offset + i + 1;
      return [token, `#${hex(n * 47 + 13)}${hex(n * 91 + 101)}${hex(n * 29 + 211)}`];
    }),
  ) as ThemeColors;
  // Dos colores en `oklch()`, que la librería no entiende: una serie y un paso de la escala que
  // ella tiene que mezclar.
  colors.chart1 = mode === "light" ? "oklch(62% 0.19 31)" : "oklch(71% 0.17 143)";
  colors.chartSequential2 = mode === "light" ? "oklch(55% 0.2 301)" : "oklch(80% 0.12 207)";
  return colors;
}

export function absurdTheme(): ThemeTokens {
  return resolveTheme({
    light: paint("light"),
    dark: paint("dark"),
    chartFont: ABSURD_FONT,
    chartFontSize: ABSURD_FONT_SIZE,
  });
}
