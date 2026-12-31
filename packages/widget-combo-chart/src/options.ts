/**
 * The combo options, read in the browser without Zod. The lists are the same ones the schema of
 * `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import {
  ACCENTS,
  type Accent,
  choice,
  DIFFERENCES,
  type Differences,
  decimalsOf,
  flag,
  formOf,
  GOOD_WHEN,
  type GoodWhen,
  option,
  readWords,
  type ValueForm,
} from "@mixto/widgets-kit/choices";
import { SHADED_DAYS, type ShadedDays } from "@mixto/widgets-kit/columns";
import {
  type AxesChoice,
  COMPARED_STROKES,
  LINE_THICKNESSES,
  type LineLook,
  MAX_SERIES,
  type MarginsChoice,
  type Marks,
  readAxes,
  readColors,
  readMargins,
  readMarks,
  readNames,
} from "@mixto/widgets-kit/series";

export { DIFFERENCES, MAX_SERIES };

/** Each measure in a drawing of its own, one under another, or the lines over the bars. */
export const LAYOUTS = ["apart", "over"] as const;
export type Layout = (typeof LAYOUTS)[number];
/** Which one goes on top, when each has its own drawing. */
export const FIRSTS = ["lines", "bars"] as const;
export type First = (typeof FIRSTS)[number];
export const LINE_HEIGHTS = ["small", "medium", "large"] as const;
export type LineHeight = (typeof LINE_HEIGHTS)[number];
export const LINE_STARTS = ["values", "zero"] as const;
export type LineStart = (typeof LINE_STARTS)[number];
/** Between two dates something happened; between two names there is nothing to join. */
export const JOINS = ["dates", "always", "never"] as const;
export type Join = (typeof JOINS)[number];
export const FILLS = ["soft", "full"] as const;
export type Fill = (typeof FILLS)[number];
/** Where the figures go: in a table, each one over its bar and its point, on an axis, or both. */
export const FIGURES = ["columns", "axis", "both"] as const;
export type Figures = (typeof FIGURES)[number];
export const HEADLINES = ["both", "bars", "lines", "none"] as const;
export type Headline = (typeof HEADLINES)[number];

export interface ComboOptions {
  /** The bars one on top of another, instead of side by side. */
  readonly stacked: boolean;
  /** The name of each bar and line series, in the order of its slot. */
  readonly barNames: readonly string[];
  readonly lineNames: readonly string[];
  /** The color of the palette each one asks for, in the same order; `undefined`, its place's. */
  readonly barColors: readonly (Accent | undefined)[];
  readonly lineColors: readonly (Accent | undefined)[];
  readonly showLegend: boolean;
  /** The lines curve between their points. */
  readonly smooth: boolean;
  /** The shape of the left axis (the bars) and that of the right one (the lines). */
  readonly leftForm: ValueForm;
  readonly rightForm: ValueForm;
  readonly marks: Marks;
  readonly layout: Layout;
  readonly first: First;
  readonly lineHeight: LineHeight;
  readonly lineStart: LineStart;
  readonly join: Join;
  /** The ground is seen around a line that goes over bars. */
  readonly lineHalo: boolean;
  readonly fill: Fill;
  readonly figures: Figures;
  readonly headline: Headline;
  /** Say whether they move together, or which one is the highest. */
  readonly sayTogether: boolean;
  readonly shade: ShadedDays;
  readonly showCard: boolean;
  /** Draw and say what each measure is compared with. */
  readonly showCompared: boolean;
  readonly showPeriods: boolean;
  readonly differences: Differences;
  readonly changeDecimals: number | null;
  /** Which way is good, of each measure: more of one may be good and more of the other, bad. */
  readonly barsGoodWhen: GoodWhen;
  readonly linesGoodWhen: GoodWhen;
  readonly judgeOpenPeriod: boolean;
  readonly words: { readonly compared: string; readonly difference: string };
  readonly look: LineLook;
  /** What is said of the axis of the bars and of the categories, and what is of that of the lines. */
  readonly leftAxes: AxesChoice;
  readonly rightAxes: AxesChoice;
  readonly margins: MarginsChoice;
}

type Side = "left" | "right";

/** The shape of an axis, by its prefix: `leftFormat`, `leftDecimals`, `leftAbbreviate`. */
const formAt = (options: unknown, side: Side): ValueForm =>
  formOf({
    format: option(options, `${side}Format`),
    decimals: option(options, `${side}Decimals`),
    abbreviate: option(options, `${side}Abbreviate`),
  });

/** What is said of an axis: its own ends and title, and what both share. */
const axesAt = (options: unknown, side: Side): AxesChoice =>
  readAxes({
    axisMin: option(options, `${side}Min`),
    axisMax: option(options, `${side}Max`),
    valueTitle: option(options, `${side}Title`),
    showCategories: option(options, "showCategories"),
    categoryTitle: option(options, "categoryTitle"),
    gridLines: option(options, "gridLines"),
  });

export function readOptions(options: unknown): ComboOptions {
  const { compared, difference } = readWords(options);
  return {
    stacked: flag(option(options, "stacked"), false),
    barNames: readNames(options, "barNames"),
    lineNames: readNames(options, "lineNames"),
    barColors: readColors(options, "barColors"),
    lineColors: readColors(options, "lineColors"),
    showLegend: flag(option(options, "showLegend"), true),
    smooth: flag(option(options, "smooth"), true),
    leftForm: formAt(options, "left"),
    rightForm: formAt(options, "right"),
    marks: readMarks(options),
    layout: choice(LAYOUTS, option(options, "layout"), "apart"),
    first: choice(FIRSTS, option(options, "first"), "lines"),
    lineHeight: choice(LINE_HEIGHTS, option(options, "lineHeight"), "medium"),
    lineStart: choice(LINE_STARTS, option(options, "lineStart"), "values"),
    join: choice(JOINS, option(options, "join"), "dates"),
    lineHalo: flag(option(options, "lineHalo"), true),
    fill: choice(FILLS, option(options, "fill"), "soft"),
    figures: choice(FIGURES, option(options, "figures"), "columns"),
    headline: choice(HEADLINES, option(options, "headline"), "both"),
    sayTogether: flag(option(options, "sayTogether"), true),
    shade: choice(SHADED_DAYS, option(options, "shade"), "none"),
    showCard: flag(option(options, "showCard"), true),
    showCompared: flag(option(options, "showCompared"), true),
    showPeriods: flag(option(options, "showPeriods"), true),
    differences: choice(DIFFERENCES, option(options, "differences"), "percent"),
    changeDecimals: decimalsOf(option(options, "changeDecimals")),
    barsGoodWhen: choice(GOOD_WHEN, option(options, "barsGoodWhen"), "neither"),
    linesGoodWhen: choice(GOOD_WHEN, option(options, "linesGoodWhen"), "neither"),
    judgeOpenPeriod: flag(option(options, "judgeOpenPeriod"), false),
    words: { compared, difference },
    look: {
      thickness: choice(LINE_THICKNESSES, option(options, "thickness"), "normal"),
      strength: "soft",
      points: flag(option(options, "showPoints"), false),
      comparedColor: ACCENTS.find((accent) => accent === option(options, "comparedColor")),
      comparedStroke: choice(COMPARED_STROKES, option(options, "comparedStroke"), "solid"),
    },
    leftAxes: axesAt(options, "left"),
    rightAxes: axesAt(options, "right"),
    margins: readMargins(options),
  };
}
