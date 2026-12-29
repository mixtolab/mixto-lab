/**
 * The scatter options, read in the browser without Zod. The lists and limits are the same ones the
 * schema of `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import { choice, decimalsOf, flag, option } from "@mixto/widgets-kit/choices";
import { intOf, numberOf, textOf } from "@mixto/widgets-kit/parts";

/** Where the line that splits an axis in two goes: the quadrants come from there. */
export const LINES = ["average", "median", "value", "none"] as const;
export type Line = (typeof LINES)[number];

/** The four quadrants, by their corner. */
export const QUADRANTS = ["topRight", "topLeft", "bottomLeft", "bottomRight"] as const;
export type Quadrant = (typeof QUADRANTS)[number];

export const QUADRANT_NAME_MAX = 30;
/** How many points are drawn at most: those that follow are not drawn, and it is said. */
export const MIN_POINTS = 10;
export const MAX_POINTS = 2000;
/** How many groups (colors) are drawn at most; those past it are gathered into «Otros». */
export const MIN_GROUPS = 2;
export const MAX_GROUPS = 12;

export interface ScatterOptions {
  readonly xLine: Line;
  readonly yLine: Line;
  /** Where the line with `value` goes. Without a number, that axis has no line. */
  readonly xValue: number | null;
  readonly yValue: number | null;
  /** The name of each quadrant; `null`: without name. */
  readonly topRight: string | null;
  readonly topLeft: string | null;
  readonly bottomLeft: string | null;
  readonly bottomRight: string | null;
  /** Below the drawing, how many points fall in each quadrant. */
  readonly showCounts: boolean;
  readonly showLegend: boolean;
  readonly xDecimals: number | null;
  readonly yDecimals: number | null;
  readonly maxPoints: number;
  readonly maxGroups: number;
}

export const DEFAULT_OPTIONS: ScatterOptions = {
  xLine: "average",
  yLine: "average",
  xValue: null,
  yValue: null,
  topRight: null,
  topLeft: null,
  bottomLeft: null,
  bottomRight: null,
  showCounts: true,
  showLegend: true,
  xDecimals: null,
  yDecimals: null,
  maxPoints: 500,
  // The theme palette has six colors: with more groups they repeat.
  maxGroups: 6,
};

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): ScatterOptions {
  const name = (key: Quadrant) => textOf(option(options, key), QUADRANT_NAME_MAX);
  return {
    xLine: choice(LINES, option(options, "xLine"), DEFAULT_OPTIONS.xLine),
    yLine: choice(LINES, option(options, "yLine"), DEFAULT_OPTIONS.yLine),
    xValue: numberOf(option(options, "xValue")),
    yValue: numberOf(option(options, "yValue")),
    topRight: name("topRight"),
    topLeft: name("topLeft"),
    bottomLeft: name("bottomLeft"),
    bottomRight: name("bottomRight"),
    showCounts: flag(option(options, "showCounts"), DEFAULT_OPTIONS.showCounts),
    showLegend: flag(option(options, "showLegend"), DEFAULT_OPTIONS.showLegend),
    xDecimals: decimalsOf(option(options, "xDecimals")),
    yDecimals: decimalsOf(option(options, "yDecimals")),
    maxPoints: intOf(
      option(options, "maxPoints"),
      MIN_POINTS,
      MAX_POINTS,
      DEFAULT_OPTIONS.maxPoints,
    ),
    maxGroups: intOf(
      option(options, "maxGroups"),
      MIN_GROUPS,
      MAX_GROUPS,
      DEFAULT_OPTIONS.maxGroups,
    ),
  };
}
