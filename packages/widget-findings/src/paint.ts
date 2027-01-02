/** What each thing is painted with (ADR 0411): always with colors of the theme. */
import { type ChartTheme, mixThemeColors } from "@mixto/core";
import type { FindingsOptions } from "./options";

type Side = FindingsOptions["color"];

export interface Paint {
  /** The line, and the same one before the window. */
  readonly hue: string;
  readonly soft: string;
  /** What did not meet its goal, or did not come. */
  readonly miss: string;
}

const SOFT = 0.5;

/** The color an option names. */
function colorOf({ diverging, categorical, text }: ChartTheme, side: Side): string {
  const found =
    side === "low"
      ? diverging[0]
      : side === "high"
        ? diverging[diverging.length - 1]
        : categorical[Number(side.slice("chart".length)) - 1];
  return found ?? text;
}

export function paintOf(
  { color, missColor }: Pick<FindingsOptions, "color" | "missColor">,
  theme: ChartTheme,
): Paint {
  const hue = colorOf(theme, color);
  return {
    hue,
    soft: mixThemeColors(theme.background, hue, SOFT),
    miss: colorOf(theme, missColor),
  };
}
