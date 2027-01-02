/** The colors of what adds and of what takes, all of them from the theme. */
import { type ChartTheme, contrastRatio, mixThemeColors } from "@mixto/core";
import { ACCENTS, type GoodWhen } from "@mixto/widgets-kit/choices";
import { inkOver } from "@mixto/widgets-kit/parts/paint";
import type { BridgeOptions, SeriesColor } from "./options";

export interface Side {
  readonly full: string;
  readonly soft: string;
}
export type Way = "up" | "down";
export interface Paints extends Readonly<Record<Way, Side>> {
  /** Where it comes from, and what there is after a step. */
  readonly quiet: string;
  /** The ink that is read over a color. */
  readonly over: (color: string) => string;
}

/** How much of its color a cause that does not weigh has, over a light surface and a dark one. */
const SOFT = { light: 0.34, dark: 0.46 } as const;
/** And how much of the text, what is neither good nor bad. */
const NEITHER = 0.62;
const QUIET = 0.15;

export const wayOf = (delta: number): Way => (delta < 0 ? "down" : "up");

export function paintsOf(
  theme: ChartTheme,
  { upColor, downColor, goodWhen }: Pick<BridgeOptions, "upColor" | "downColor" | "goodWhen">,
  /** The period is not over: it is not said whether it is good. */
  isOpen: boolean,
): Paints {
  const { background, text, trend, categorical } = theme;
  const from = (color: string) => contrastRatio(color, "#000000") ?? 1;
  const soft = from(text) > from(background) ? SOFT.dark : SOFT.light;
  const judged: GoodWhen = isOpen ? "neither" : goodWhen;
  const own: Readonly<Record<GoodWhen, readonly [string, string]>> = {
    up: [trend.up, trend.down],
    down: [trend.down, trend.up],
    neither: [categorical[0] ?? text, mixThemeColors(background, text, NEITHER)],
  };
  const side = (color: SeriesColor, otherwise: string): Side => {
    const full = color === "auto" ? otherwise : (categorical[ACCENTS.indexOf(color)] ?? otherwise);
    return { full, soft: mixThemeColors(background, full, soft) };
  };
  const [up, down] = own[judged];
  return {
    up: side(upColor, up),
    down: side(downColor, down),
    quiet: mixThemeColors(background, text, QUIET),
    over: inkOver(theme),
  };
}
