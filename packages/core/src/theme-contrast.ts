/**
 * The contrast of a theme: which texts do not read well over their background. It serves the
 * factory theme test and the app, which shows it before accepting a new factory theme (ADR 0276).
 */
import { contrastRatio } from "./color-contrast";
import { THEME_MODES, type ThemeColorToken, type ThemeMode, type ThemeTokens } from "./theme";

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
