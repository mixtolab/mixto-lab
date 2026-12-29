/**
 * What changes on moving from one theme to another and which texts are left not reading well: what
 * is shown before accepting a new factory theme (ADR 0276).
 */
import {
  isReadable,
  type PairContrast,
  THEME_COLOR_TOKENS,
  THEME_MODES,
  type ThemeColorToken,
  type ThemeMode,
  type ThemeSetting,
  type ThemeTokens,
  themeContrast,
} from "@mixto/core";

export interface PairComparison extends Omit<PairContrast, "ratio"> {
  now: number | null;
  next: number | null;
  /** The colors it would have: the text and its background. */
  colors: { text: string; background: string };
}

export interface ThemeComparison {
  /** How many text and background combinations are measured. */
  pairs: number;
  /** How many do not reach the minimum today. */
  unreadableNow: number;
  /** Those that would not reach the minimum with the other theme. */
  unreadableNext: PairComparison[];
  colors: { mode: ThemeMode; token: ThemeColorToken; now: string; next: string }[];
  settings: { key: ThemeSetting; now: string | number; next: string | number }[];
}

const SETTINGS = [
  "radius",
  "spacingUnit",
  "density",
  "fontSans",
  "fontHeading",
  "fontMono",
  "chartFont",
  "chartFontSize",
] as const satisfies readonly ThemeSetting[];

export function compareThemes(now: ThemeTokens, next: ThemeTokens): ThemeComparison {
  const before = themeContrast(now);
  const after = themeContrast(next);
  return {
    pairs: after.length,
    unreadableNow: before.filter((pair) => !isReadable(pair)).length,
    unreadableNext: after.flatMap((pair, index) => {
      if (isReadable(pair)) return [];
      const { mode, text, background, ratio } = pair;
      const colors = { text: next[mode][text], background: next[mode][background] };
      return [{ mode, text, background, now: before[index]?.ratio ?? null, next: ratio, colors }];
    }),
    colors: THEME_MODES.flatMap((mode) =>
      THEME_COLOR_TOKENS.filter((token) => now[mode][token] !== next[mode][token]).map((token) => ({
        mode,
        token,
        now: now[mode][token],
        next: next[mode][token],
      })),
    ),
    settings: SETTINGS.filter((key) => now[key] !== next[key]).map((key) => ({
      key,
      now: now[key],
      next: next[key],
    })),
  };
}
