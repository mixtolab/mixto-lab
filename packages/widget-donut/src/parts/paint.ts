/** The colors of each part, all of them from the theme. */
import { type ChartTheme, contrastRatio, mixThemeColors } from "@mixto/core";
import { ACCENTS, type Accent } from "@mixto/widgets-kit/choices";
import { lookOf } from "@mixto/widgets-kit/names";
import type { PartsOptions } from "./options";
import type { Part } from "./reading";

export interface Shades {
  readonly full: string;
  /** What was already there. */
  readonly soft: string;
  /** What is told apart by its strength, and what is not. */
  readonly strong: string;
  readonly pale: string;
}

/** How much of its color each shade has, over a light surface and over a dark one. */
const LIGHT = { soft: 0.24, strong: 0.42, pale: 0.17 } as const;
const DARK = { soft: 0.36, strong: 0.62, pale: 0.28 } as const;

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
  { categorical, background, text, axisLabel }: ChartTheme,
  { paint, accent, names }: Pick<PartsOptions, "paint" | "accent" | "names">,
): (part: Part) => Shades {
  const against = (color: string) => contrastRatio(background, color) ?? 0;
  const isDark = against("#ffffff") > against("#000000");
  const amount = isDark ? DARK : LIGHT;
  const shades = (color: string): Shades => ({
    full: color,
    soft: mixThemeColors(background, color, amount.soft),
    strong: mixThemeColors(background, color, amount.strong),
    pale: mixThemeColors(background, color, amount.pale),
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
