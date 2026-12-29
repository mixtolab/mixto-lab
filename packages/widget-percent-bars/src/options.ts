/**
 * The options of the 100 % bars, read in the browser without Zod. The lists and limits are the same
 * ones the schema of `index.ts` uses; `options.test.ts` checks that they give the same.
 */
import { choice, flag, option } from "@mixto/widgets-kit/choices";
import { intOf } from "@mixto/widgets-kit/parts";

/** Which way the bars grow. Lying down, the name of each category is read whole. */
export const ORIENTATIONS = ["horizontal", "vertical"] as const;
export type Orientation = (typeof ORIENTATIONS)[number];

/** How many bars and how many series are drawn at most; what goes past is gathered into «Otros». */
export const MIN_CATEGORIES = 2;
export const MAX_CATEGORIES = 50;
export const MIN_SERIES = 2;
export const MAX_SERIES = 12;

export interface PercentBarsOptions {
  readonly orientation: Orientation;
  readonly showLegend: boolean;
  /** The percentage written inside each segment. */
  readonly showLabels: boolean;
  readonly maxCategories: number;
  readonly maxSeries: number;
}

export const DEFAULT_OPTIONS: PercentBarsOptions = {
  orientation: "horizontal",
  showLegend: true,
  showLabels: false,
  maxCategories: 12,
  // The theme palette has six colors: with more series they repeat.
  maxSeries: 6,
};

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): PercentBarsOptions {
  return {
    orientation: choice(ORIENTATIONS, option(options, "orientation"), DEFAULT_OPTIONS.orientation),
    showLegend: flag(option(options, "showLegend"), DEFAULT_OPTIONS.showLegend),
    showLabels: flag(option(options, "showLabels"), DEFAULT_OPTIONS.showLabels),
    maxCategories: intOf(
      option(options, "maxCategories"),
      MIN_CATEGORIES,
      MAX_CATEGORIES,
      DEFAULT_OPTIONS.maxCategories,
    ),
    maxSeries: intOf(
      option(options, "maxSeries"),
      MIN_SERIES,
      MAX_SERIES,
      DEFAULT_OPTIONS.maxSeries,
    ),
  };
}
