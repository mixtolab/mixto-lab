/**
 * The line options, read in the browser without Zod. The lists are the same ones the schema of
 * `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import {
  ACCENTS,
  type Accent,
  choice,
  decimalsOf,
  flag,
  formOf,
  GOOD_WHEN,
  type GoodWhen,
  option,
  type ValueForm,
} from "@mixto/widgets-kit/choices";
import {
  COLUMN_DAYS,
  type ColumnDays,
  SHADED_DAYS,
  type ShadedDays,
  TABLE_PLACES,
  type TablePlace,
} from "@mixto/widgets-kit/columns";
import {
  type AxesChoice,
  COMPARED_STROKES,
  FILL_STRENGTHS,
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
  SERIES_TONES,
  type SeriesTone,
} from "@mixto/widgets-kit/series";

export { MAX_SERIES };

/** Without fill, each filled down to zero, or stacked: each one over the previous one. */
export const AREAS = ["none", "filled", "stacked"] as const;
/** Since version 6, on its own it is only filled over a zero (`axis-start.ts`). */
export const FILLS = ["auto", ...AREAS] as const;
export type Area = (typeof FILLS)[number];

/** Where the value axis starts: at zero, close to the values, or what lets them be seen. */
export const AXIS_STARTS = ["auto", "zero", "values"] as const;
export type AxisStart = (typeof AXIS_STARTS)[number];

/** Where the figures go: in a table, each one over its point, on an axis at the side, or both. */
export const FIGURES = ["columns", "axis", "both", "none"] as const;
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

/** Maximum length of the words whoever builds the page puts in the place of ours. */
export const MAX_WORD = 40;

/** What the rows and the card call things. Empty, as the widget says it in each language. */
export interface LineWords {
  /** The line itself, beside what it is compared with. */
  readonly current: string;
  readonly compared: string;
  readonly difference: string;
}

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
  readonly axisStart: AxisStart;
  readonly figures: Figures;
  readonly headline: Headline;
  readonly measures: Measures;
  readonly differences: Differences;
  /** Which way is good: it colors the differences. By default none is, because nobody said it. */
  readonly goodWhen: GoodWhen;
  readonly judgeOpenPeriod: boolean;
  readonly shade: ShadedDays;
  readonly smooth: boolean;
  readonly tablePlace: TablePlace;
  readonly columnDays: ColumnDays;
  /** The row of the table with the values themselves. */
  readonly showValues: boolean;
  readonly words: LineWords;
  /** The decimals of the percentages of a difference; `null`, as many as each place takes. */
  readonly changeDecimals: number | null;
  /** On pointing at a column, a card says it whole. */
  readonly showCard: boolean;
  /** And how high its value is among all of them. */
  readonly showRank: boolean;
  readonly axes: AxesChoice;
  /** Say where the line of zero is, or where the values begin if it is not at zero. */
  readonly showStart: boolean;
  readonly margins: MarginsChoice;
  readonly look: LineLook;
}

const word = (options: unknown, key: string): string => {
  const given = option(options, key);
  return typeof given === "string" ? given.trim().slice(0, MAX_WORD) : "";
};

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
    area: choice(FILLS, option(options, "area"), "auto"),
    names: readNames(options, "names"),
    showLegend: flag(option(options, "showLegend"), true),
    showPeriods: flag(option(options, "showPeriods"), true),
    showCompared: flag(option(options, "showCompared"), true),
    form: formOf(options),
    marks: readMarks(options),
    styles: readStyles(options),
    colors: readColors(options, "colors"),
    endValues: flag(option(options, "endValues"), true),
    axisStart: choice(AXIS_STARTS, option(options, "axisStart"), "auto"),
    figures: choice(FIGURES, option(options, "figures"), "columns"),
    headline: choice(HEADLINES, option(options, "headline"), "total"),
    measures: choice(MEASURES, option(options, "measures"), "together"),
    differences: choice(DIFFERENCES, option(options, "differences"), "both"),
    goodWhen: choice(GOOD_WHEN, option(options, "goodWhen"), "neither"),
    judgeOpenPeriod: flag(option(options, "judgeOpenPeriod"), false),
    shade: choice(SHADED_DAYS, option(options, "shade"), "none"),
    smooth: flag(option(options, "smooth"), true),
    tablePlace: choice(TABLE_PLACES, option(options, "tablePlace"), "around"),
    columnDays: choice(COLUMN_DAYS, option(options, "columnDays"), "auto"),
    showValues: flag(option(options, "showValues"), true),
    words: {
      current: word(options, "currentName"),
      compared: word(options, "comparedName"),
      difference: word(options, "differenceName"),
    },
    changeDecimals: decimalsOf(option(options, "changeDecimals")),
    showCard: flag(option(options, "showCard"), true),
    showRank: flag(option(options, "showRank"), true),
    axes: readAxes(options),
    showStart: flag(option(options, "showStart"), true),
    margins: readMargins(options),
    look: {
      thickness: choice(LINE_THICKNESSES, option(options, "thickness"), "normal"),
      strength: choice(FILL_STRENGTHS, option(options, "areaStrength"), "soft"),
      points: flag(option(options, "showPoints"), false),
      comparedColor: ACCENTS.find((accent) => accent === option(options, "comparedColor")),
      comparedStroke: choice(COMPARED_STROKES, option(options, "comparedStroke"), "solid"),
    },
  };
}
