/**
 * A theme of colors, font and size that resemble nothing: each token different, also those that
 * follow another, and no color repeated between light and dark. That way, something painted that
 * does not come from the active mode's token is seen.
 */
import {
  resolveTheme,
  THEME_COLOR_TOKENS,
  type ThemeColors,
  type ThemeMode,
  type ThemeTokens,
} from "@mixto/core";

/** Far from the factory one (12), so that a size the library puts on its own is seen. */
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
  // Two colors in `oklch()`, which the library does not understand: a series and a step of the
  // scale it has to mix.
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
