/**
 * The heat map options, read in the browser without Zod. The lists and limits are the same ones the
 * schema of `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import {
  choice,
  DEFAULT_FORM,
  flag,
  formOf,
  option,
  type ValueForm,
} from "@mixto/widgets-kit/choices";
import { intOf } from "@mixto/widgets-kit/parts";

/** Where the color scale starts from: the lowest value, or zero. */
export const SCALE_FROM = ["min", "zero"] as const;
export type ScaleFrom = (typeof SCALE_FROM)[number];

/** How many columns and rows are drawn at most: those that follow are not drawn, and it is said. */
export const MIN_SIDE = 2;
export const MAX_COLUMNS = 60;
export const MAX_ROWS = 40;

export interface HeatmapOptions extends ValueForm {
  /** The value written inside each cell. */
  readonly showValues: boolean;
  /** The color scale, with its lowest and highest value. */
  readonly showScale: boolean;
  readonly scaleFrom: ScaleFrom;
  readonly maxColumns: number;
  readonly maxRows: number;
}

export const DEFAULT_OPTIONS: HeatmapOptions = {
  ...DEFAULT_FORM,
  showValues: false,
  showScale: true,
  scaleFrom: "min",
  // A month of days by the hours of the day fits whole.
  maxColumns: 31,
  maxRows: 24,
};

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): HeatmapOptions {
  return {
    ...formOf(options),
    showValues: flag(option(options, "showValues"), DEFAULT_OPTIONS.showValues),
    showScale: flag(option(options, "showScale"), DEFAULT_OPTIONS.showScale),
    scaleFrom: choice(SCALE_FROM, option(options, "scaleFrom"), DEFAULT_OPTIONS.scaleFrom),
    maxColumns: intOf(
      option(options, "maxColumns"),
      MIN_SIDE,
      MAX_COLUMNS,
      DEFAULT_OPTIONS.maxColumns,
    ),
    maxRows: intOf(option(options, "maxRows"), MIN_SIDE, MAX_ROWS, DEFAULT_OPTIONS.maxRows),
  };
}
