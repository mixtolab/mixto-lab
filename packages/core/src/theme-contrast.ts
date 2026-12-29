/**
 * The contrast of a theme: which texts do not read well over their background. It serves the
 * factory theme test and the app, which shows it before accepting a new factory theme (ADR 0276).
 */
import { THEME_MODES, type ThemeColorToken, type ThemeMode, type ThemeTokens } from "./theme";
import { themeColorToHex } from "./theme-color";

/** The WCAG 2.1 minimum (level AA) for normal size text. */
export const MIN_TEXT_CONTRAST = 4.5;

/**
 * Text over background pairs as the app uses them:
 * - each XForeground over its X;
 * - the main text over background, surface and muted (status boxes in members);
 * - the muted text over background, surface, muted and accent (hover of rows and cards);
 * - the semantic colors that the app uses as text (primary, danger, warning, success) over
 *   background and surface, plus danger and success over accent (hover of the connections list).
 */
export const TEXT_BACKGROUND_PAIRS: ReadonlyArray<readonly [ThemeColorToken, ThemeColorToken]> = [
  ["foreground", "background"],
  ["foreground", "surface"],
  ["foreground", "muted"],
  ["surfaceForeground", "surface"],
  ["mutedForeground", "background"],
  ["mutedForeground", "surface"],
  ["mutedForeground", "muted"],
  ["mutedForeground", "accent"],
  ["primaryForeground", "primary"],
  ["accentForeground", "accent"],
  // The sidebar: its text, the chosen section and what the person and the workspace say.
  ["surfaceForeground", "sidebar"],
  ["mutedForeground", "sidebar"],
  ["accentForeground", "sidebarActive"],
  ["dangerForeground", "danger"],
  ["primary", "background"],
  ["primary", "surface"],
  ["danger", "background"],
  ["danger", "surface"],
  ["danger", "accent"],
  ["warning", "background"],
  ["warning", "surface"],
  ["success", "background"],
  ["success", "surface"],
  ["success", "accent"],
  // Text of a chart: axis labels over the page and over a card, and the tooltip.
  ["chartAxisLabel", "background"],
  ["chartAxisLabel", "surface"],
  ["chartTooltipForeground", "chartTooltip"],
];

/** Red, green, blue and opacity, from 0 to 1. */
type Rgba = readonly [number, number, number, number];

function parts(color: string): Rgba {
  const hex = themeColorToHex(color).slice(1);
  const at = (index: number) => Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16) / 255;
  return [at(0), at(1), at(2), hex.length === 8 ? at(3) : 1];
}

/** `top` painted over `under`, which is opaque. */
function over(top: Rgba, under: Rgba): Rgba {
  const alpha = top[3];
  const mix = (a: number, b: number) => a * alpha + b * (1 - alpha);
  return [mix(top[0], under[0]), mix(top[1], under[1]), mix(top[2], under[2]), 1];
}

/** Relative luminance according to WCAG 2.1 (sRGB, IEC 61966-2-1) of an opaque color. */
function luminance([r, g, b]: Rgba): number {
  const linear = (srgb: number) =>
    srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/**
 * WCAG contrast ratio of a text over a background (between 1 and 21). A background with transparency
 * is measured over `page`, the screen's, and a text with transparency, over its background. `null` if
 * it cannot be known: the screen's is also transparent, and what is underneath is put by the browser.
 */
export function contrastRatio(text: string, background: string, page = background): number | null {
  let under = parts(background);
  if (under[3] < 1) {
    const pageColor = parts(page);
    if (pageColor[3] < 1) return null;
    under = over(under, pageColor);
  }
  const a = luminance(over(parts(text), under));
  const b = luminance(under);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export interface PairContrast {
  mode: ThemeMode;
  text: ThemeColorToken;
  background: ThemeColorToken;
  /** The contrast ratio, or `null` if it cannot be measured (see `contrastRatio`). */
  ratio: number | null;
}

/**
 * The contrast of each text and background pair of a theme, in both modes and always in the same order.
 */
export function themeContrast(tokens: ThemeTokens): PairContrast[] {
  return THEME_MODES.flatMap((mode) =>
    TEXT_BACKGROUND_PAIRS.map(([text, background]) => {
      const colors = tokens[mode];
      const ratio = contrastRatio(colors[text], colors[background], colors.background);
      return { mode, text, background, ratio };
    }),
  );
}

/** Whether a pair reads well. One that cannot be measured is not taken as good. */
export const isReadable = ({ ratio }: Pick<PairContrast, "ratio">): boolean =>
  ratio !== null && ratio >= MIN_TEXT_CONTRAST;
