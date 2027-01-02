/** What each thing is painted with (ADR 0413): always with colors of the theme. */
import { type ChartTheme, mixThemeColors } from "@mixto/core";
import type { ScatterOptions } from "./options";
import { isLoud, type Point, type Reading } from "./read";

type Side = ScatterOptions["normalColor"];

export interface Paint {
  /** What is usual: its surface, and the points that are in it. */
  readonly normal: string;
  /** Over it, under it, and the corner that matters. */
  readonly over: string;
  readonly under: string;
  readonly star: string;
  /** Each group has its own color. */
  readonly tinted: boolean;
  readonly hue: (group: number) => string;
  readonly of: (point: Point) => string;
  /** The same color for what is written: it has to be read. */
  readonly ink: (color: string) => string;
}

/** With more groups than this, a color for each one tells nothing apart. */
const FEW_GROUPS = 3;
const INK = 0.76;

/** The color an option names. */
export function colorOf(theme: ChartTheme, side: Side): string {
  const { diverging, categorical, text } = theme;
  const found =
    side === "low"
      ? diverging[0]
      : side === "high"
        ? diverging[diverging.length - 1]
        : categorical[Number(side.slice("chart".length)) - 1];
  return found ?? text;
}

export function paintOf(reading: Reading, chosen: ScatterOptions, theme: ChartTheme): Paint {
  const { groups, kind } = reading;
  const toneOf = (side: Side) => colorOf(theme, side);
  const [normal, over, under, star] = [
    toneOf(chosen.normalColor),
    toneOf(chosen.overColor),
    toneOf(chosen.underColor),
    toneOf(chosen.starColor),
  ];
  const tinted =
    groups.length > 1 &&
    (chosen.tint === "always" || (chosen.tint === "auto" && groups.length <= FEW_GROUPS));
  // A group with the color of what is usual would be taken for it, when that is a surface.
  const isPainted =
    (kind === "follow" && chosen.whose === "all") ||
    (kind === "corners" && chosen.star !== "none" && reading.counts !== null);
  const free = theme.categorical.filter((one) => !isPainted || one !== normal);
  // Those with the most points have a color of their own; what is left shares a gray.
  const order = groups
    .map((group, at) => ({ group, at }))
    .sort((a, b) =>
      groups.length > free.length
        ? Number(a.group.rest) - Number(b.group.rest) ||
          b.group.points.length - a.group.points.length
        : a.at - b.at,
    );
  const hues = new Map(order.map(({ at }, place) => [at, free[place] ?? theme.axisLabel]));
  const hue = (group: number) => hues.get(group) ?? theme.axisLabel;
  return {
    normal,
    over,
    under,
    star,
    tinted,
    hue,
    of: (point) =>
      tinted
        ? hue(point.group)
        : !isLoud(reading, chosen.star, point)
          ? normal
          : kind === "corners"
            ? star
            : point.off > 0
              ? over
              : under,
    ink: (one) => mixThemeColors(theme.text, one, INK),
  };
}
