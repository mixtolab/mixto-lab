/** The colors of each part, all of them from the theme. */
import { type ChartTheme, contrastRatio, mixThemeColors, themeColorToHex } from "@mixto/core";
import { ACCENTS, type Accent } from "../choices";
import { lookOf } from "../names";
import type { PartsOptions } from "./options";
import type { Part } from "./reading";

export interface Shades {
  readonly full: string;
  /** What was already there. */
  readonly soft: string;
  /** What is told apart by its strength, and what is not. */
  readonly strong: string;
  readonly pale: string;
  /** Beside a pale one of the same color, the next of them. */
  readonly faint: string;
}

/** What decides how strong the color of a part is. */
export interface Strength {
  /** Each part has the whole of its color. */
  readonly full: boolean;
  /** The strength says which parts make half of the whole. */
  readonly halves: boolean;
  /** This one is of that half. */
  readonly strong: boolean;
  readonly chosen: boolean;
}

/**
 * The color of what was already there, which is what is seen the most of a part. Where all of them have
 * the whole of their color, what is chosen has it too: with less it would be told apart by being paler.
 */
export function coverOf(shades: Shades, { full, halves, strong, chosen }: Strength): string {
  if (full) return shades.full;
  if (chosen) return shades.strong;
  return halves ? (strong ? shades.strong : shades.pale) : shades.soft;
}

/** How much of its color each shade has, over a light surface and over a dark one. */
const LIGHT = { soft: 0.24, strong: 0.42, pale: 0.17, faint: 0.1 } as const;
const DARK = { soft: 0.36, strong: 0.62, pale: 0.28, faint: 0.18 } as const;

/** How much light a color has: only to know which of two has more. */
const lightOf = (color: string): number =>
  [1, 3, 5].reduce(
    (sum, at) => sum + Number.parseInt(themeColorToHex(color).slice(at, at + 2), 16),
    0,
  );

/** A surface is dark when what is written on it is lighter than it. */
export const isDark = ({ text, background }: Pick<ChartTheme, "text" | "background">): boolean =>
  lightOf(text) > lightOf(background);

/** What is written over a color: the one of the two inks of the theme that is read best. */
export const inkOver =
  ({ text, background }: Pick<ChartTheme, "text" | "background">) =>
  (color: string): string =>
    (contrastRatio(text, color) ?? 0) >= (contrastRatio(background, color) ?? 0)
      ? text
      : background;

/** How much is left of a color each time they start again. */
const AGAIN = 0.6;

export function paintOf(
  theme: ChartTheme,
  { paint, accent, names }: Pick<PartsOptions, "paint" | "accent" | "names">,
): (part: Part) => Shades {
  const { categorical, background, text, axisLabel } = theme;
  const amount = isDark(theme) ? DARK : LIGHT;
  const shades = (color: string): Shades => ({
    full: color,
    soft: mixThemeColors(background, color, amount.soft),
    strong: mixThemeColors(background, color, amount.strong),
    pale: mixThemeColors(background, color, amount.pale),
    faint: mixThemeColors(background, color, amount.faint),
  });
  /** One color for each part: when they run out they start again, each time nearer to the text. */
  const colorAt = (place: number): string => {
    const color = categorical[place % categorical.length] ?? text;
    const turn = Math.floor(place / categorical.length);
    return turn === 0 ? color : mixThemeColors(text, color, AGAIN ** turn);
  };
  const known = new Map<string, Shades>();
  const of = (color: string) => {
    const before = known.get(color);
    if (before) return before;
    const made = shades(color);
    known.set(color, made);
    return made;
  };
  const colorOf = (one: Accent) => categorical[ACCENTS.indexOf(one)] ?? text;
  return (part) => {
    // The color somebody gave to a name is the one it has everywhere.
    const look = part.kind === "part" ? lookOf(names, part.name) : null;
    if (look) return of(colorOf(look.accent));
    if (paint === "one") return of(colorOf(accent));
    if (part.kind !== "part") return of(axisLabel);
    return of(colorAt(part.place));
  };
}
