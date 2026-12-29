/**
 * The donut options, read in the browser without Zod. The lists and limits are the same ones the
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
import { PALETTE_FILLS } from "@mixto/widgets-kit/legend";
import { intOf, textOf } from "@mixto/widgets-kit/parts";

/** With a hole (donut) or whole. */
export const SHAPES = ["donut", "pie"] as const;
export type Shape = (typeof SHAPES)[number];

/** What goes with the name of each part in the list. */
export const LEGEND_VALUES = ["both", "value", "share", "none"] as const;
export type LegendValues = (typeof LEGEND_VALUES)[number];

/** How many parts are drawn at most; what goes past is gathered into «Otros». */
export const MIN_SLICES = 2;
export const MAX_SLICES = 24;
export const TOTAL_LABEL_MAX = 40;

export interface DonutOptions extends ValueForm {
  readonly shape: Shape;
  /** The total, in the hole of the donut. Without a hole it is not shown. */
  readonly showTotal: boolean;
  /** What it says below the total; `null`: «Total», in the screen language. */
  readonly totalLabel: string | null;
  readonly showLegend: boolean;
  readonly legendValues: LegendValues;
  readonly maxSlices: number;
}

export const DEFAULT_OPTIONS: DonutOptions = {
  ...DEFAULT_FORM,
  shape: "donut",
  showTotal: true,
  totalLabel: null,
  showLegend: true,
  legendValues: "both",
  // As many parts as colors the theme palette has, «Otros» included: with the factory options two
  // parts never take the same color, nor as neighbors on the ring (ADR 0193).
  maxSlices: PALETTE_FILLS.length,
};

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): DonutOptions {
  return {
    ...formOf(options),
    shape: choice(SHAPES, option(options, "shape"), DEFAULT_OPTIONS.shape),
    showTotal: flag(option(options, "showTotal"), DEFAULT_OPTIONS.showTotal),
    totalLabel: textOf(option(options, "totalLabel"), TOTAL_LABEL_MAX),
    showLegend: flag(option(options, "showLegend"), DEFAULT_OPTIONS.showLegend),
    legendValues: choice(
      LEGEND_VALUES,
      option(options, "legendValues"),
      DEFAULT_OPTIONS.legendValues,
    ),
    maxSlices: intOf(
      option(options, "maxSlices"),
      MIN_SLICES,
      MAX_SLICES,
      DEFAULT_OPTIONS.maxSlices,
    ),
  };
}
