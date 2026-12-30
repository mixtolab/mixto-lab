/**
 * The line options, read in the browser without Zod. The lists are the same ones the schema of
 * `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import {
  type Accent,
  choice,
  flag,
  formOf,
  GOOD_WHEN,
  type GoodWhen,
  option,
  type ValueForm,
} from "@mixto/widgets-kit/choices";
import { SHADED_DAYS, type ShadedDays } from "@mixto/widgets-kit/columns";
import {
  MAX_SERIES,
  type Marks,
  readColors,
  readMarks,
  readNames,
  SERIES_TONES,
  type SeriesTone,
} from "@mixto/widgets-kit/series";

export { MAX_SERIES };

/** Without fill, each filled down to zero, or stacked: each one over the previous one. */
export const AREAS = ["none", "filled", "stacked"] as const;
export type Area = (typeof AREAS)[number];

/** Where the figures go: on an axis at the side, or each one over its point, in columns. */
export const FIGURES = ["axis", "columns"] as const;
export type Figures = (typeof FIGURES)[number];

/** What is said large over the lines: nothing, their total or their last value. */
export const HEADLINES = ["none", "total", "last"] as const;
export type Headline = (typeof HEADLINES)[number];

/** All the lines at once, or one at a time: whoever looks chooses which. */
export const MEASURES = ["together", "single"] as const;
export type Measures = (typeof MEASURES)[number];

/** How much the line differs from what it is compared with, in each column. */
export const DIFFERENCES = ["none", "amount", "percent", "both"] as const;
export type Differences = (typeof DIFFERENCES)[number];

export interface LineOptions {
  readonly area: Area;
  /** The name of each series, in the order of `values`. Empty: that of its column. */
  readonly names: readonly string[];
  readonly showLegend: boolean;
  /** Say which dates it compares with. */
  readonly showPeriods: boolean;
  /** Draw, behind each line, that of what it is compared with. */
  readonly showCompared: boolean;
  readonly form: ValueForm;
  readonly marks: Marks;
  /** How each series is told apart, in the order of the values; `undefined`, its color. */
  readonly styles: readonly (SeriesTone | undefined)[];
  /** The color of the palette each series asks for, in the same order; `undefined`, its place's. */
  readonly colors: readonly (Accent | undefined)[];
  /** Write each line's last value at its end. */
  readonly endValues: boolean;
  readonly fromZero: boolean;
  readonly figures: Figures;
  readonly headline: Headline;
  readonly measures: Measures;
  readonly differences: Differences;
  /** Which way is good: it colors the differences. By default none is, because nobody said it. */
  readonly goodWhen: GoodWhen;
  readonly judgeOpenPeriod: boolean;
  readonly shade: ShadedDays;
  readonly smooth: boolean;
}

function readStyles(options: unknown): (SeriesTone | undefined)[] {
  const given = option(options, "styles");
  if (!Array.isArray(given)) return [];
  return given.slice(0, MAX_SERIES).map((one) => {
    const tone = choice(SERIES_TONES, one, "solid");
    return tone === "solid" ? undefined : tone;
  });
}

export function readOptions(options: unknown): LineOptions {
  return {
    area: choice(AREAS, option(options, "area"), "filled"),
    names: readNames(options, "names"),
    showLegend: flag(option(options, "showLegend"), true),
    showPeriods: flag(option(options, "showPeriods"), true),
    showCompared: flag(option(options, "showCompared"), true),
    form: formOf(options),
    marks: readMarks(options),
    styles: readStyles(options),
    colors: readColors(options, "colors"),
    endValues: flag(option(options, "endValues"), true),
    fromZero: flag(option(options, "fromZero"), true),
    figures: choice(FIGURES, option(options, "figures"), "columns"),
    headline: choice(HEADLINES, option(options, "headline"), "total"),
    measures: choice(MEASURES, option(options, "measures"), "together"),
    differences: choice(DIFFERENCES, option(options, "differences"), "both"),
    goodWhen: choice(GOOD_WHEN, option(options, "goodWhen"), "neither"),
    judgeOpenPeriod: flag(option(options, "judgeOpenPeriod"), false),
    shade: choice(SHADED_DAYS, option(options, "shade"), "none"),
    smooth: flag(option(options, "smooth"), true),
  };
}
