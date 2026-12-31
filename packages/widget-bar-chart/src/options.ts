/**
 * The bar options, read in the browser without Zod. The lists are the same ones the schema of
 * `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import {
  ACCENTS,
  type Accent,
  choice,
  DIFFERENCES,
  type Differences,
  decimalsOf,
  type FigureWords,
  flag,
  formOf,
  GOOD_WHEN,
  type GoodWhen,
  HEADLINES,
  MEASURES,
  type Measures,
  option,
  readWords,
  type ValueForm,
} from "@mixto/widgets-kit/choices";
import {
  SHADED_DAYS,
  type ShadedDays,
  TABLE_PLACES,
  type TablePlace,
} from "@mixto/widgets-kit/columns";
import { COLUMN_LEVELS } from "@mixto/widgets-kit/gathered";
import {
  type AxesChoice,
  MAX_MARK_LABEL,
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

export { DIFFERENCES, MAX_SERIES, MEASURES, SHADED_DAYS };

/** Where the figures go: each one with its bar, on an axis at the side, or both. */
export const FIGURES = ["columns", "axis", "both"] as const;
export type Figures = (typeof FIGURES)[number];

/** What is said large over the bars; `met`, how many reach what they are measured against. */
export const BAR_HEADLINES = [...HEADLINES, "met"] as const;
export type BarHeadline = (typeof BAR_HEADLINES)[number];

/** What gathers the others: only its figure, a gray bar, one like the rest, or nothing. */
export const REST_LOOKS = ["none", "muted", "bar", "hidden"] as const;
export type RestLook = (typeof REST_LOOKS)[number];

/** What each column of dates is of: whatever fits, or what whoever builds the page says. */
export const COLUMNS_BY = ["auto", ...COLUMN_LEVELS] as const;
export type ColumnsBy = (typeof COLUMNS_BY)[number];

/** In which order the names go: as they come, or by how much each one is. */
export const ORDERS = ["given", "highest", "lowest"] as const;
export type Order = (typeof ORDERS)[number];

/** How strong the bars are: soft, with what matters in full color, or all of them in full. */
export const FILLS = ["soft", "full"] as const;
export type Fill = (typeof FILLS)[number];

export const MAX_NOTE = 60;
/** What the others are called by whoever builds the page. */
export const MAX_NAME = MAX_MARK_LABEL;
/** How many rows of bars that lie are seen before asking for the others. */
export const ROWS = { default: 12, max: 100 } as const;

export interface BarOptions {
  /** The series one on top of another, instead of side by side. */
  readonly stacked: boolean;
  /** The bars sideways: the categories from top to bottom (a ranking). */
  readonly horizontal: boolean;
  /** The name of each series, in the order of `values`. Empty: that of its column. */
  readonly names: readonly string[];
  /** The names of the series, and what each piece of a bar is. */
  readonly showLegend: boolean;
  /** Since version 2: what is over zero and what is under it, with the colors of up and down. */
  readonly bySign: boolean;
  readonly showValueAxis: boolean;
  /** A few words at the end of the title line: what the bars measure. */
  readonly note: string;
  readonly form: ValueForm;
  readonly marks: Marks;
  /** Since version 3: whether each series is what is looked at, what it goes against or its goal. */
  readonly styles: readonly (SeriesTone | undefined)[];
  readonly colors: readonly (Accent | undefined)[];
  /** The color of the level of the other period, and of what a bar lacks to get to it. */
  readonly comparedColor: Accent | undefined;
  readonly figures: Figures;
  readonly columnsBy: ColumnsBy;
  readonly order: Order;
  /**
   * What each axis is called and what is seen of it. The value axis goes at least from its minimum
   * to its maximum, because a bar that is cut says another amount.
   */
  readonly axes: AxesChoice;
  readonly margins: MarginsChoice;
  /** Which days of the week are told apart behind the bars. */
  readonly shade: ShadedDays;
  readonly fill: Fill;
  readonly headline: BarHeadline;
  readonly measures: Measures;
  readonly showCompared: boolean;
  /** Say which dates it compares with. */
  readonly showPeriods: boolean;
  /** The rows of figures: how much each bar is, and how much what it goes against. */
  readonly showValues: boolean;
  readonly showComparedValue: boolean;
  /** Where the rows of figures go when the bars stand. */
  readonly tablePlace: TablePlace;
  readonly differences: Differences;
  /** Those of the percentages of a difference; `null`, as many as each place takes. */
  readonly changeDecimals: number | null;
  readonly words: FigureWords;
  /** Which way is good: it colors the differences. By default none is, because nobody said it. */
  readonly goodWhen: GoodWhen;
  readonly judgeOpenPeriod: boolean;
  readonly rest: RestLook;
  /** What the others are called; empty, «Others». */
  readonly restName: string;
  /** The last date in full color: it is the one of now. */
  readonly lastInFull: boolean;
  /** The last one is not over: what it lacks is still to come, and it is not judged. */
  readonly lastIsOpen: boolean;
  /** Whether each series is told apart when the page opens; only the first one that says so is. */
  readonly highlighted: readonly boolean[];
  /** Whoever looks may move the reference line, only for them. */
  readonly limitMoves: boolean;
  /** The parts of a total, over its columns: how much each one is and how much it changed. */
  readonly showParts: boolean;
  readonly showShare: boolean;
  /** On pointing at a column, a card says it whole. */
  readonly showCard: boolean;
  /** And how high its value is among all of them. */
  readonly showRank: boolean;
  readonly rows: number;
}

const textOf = (given: unknown, max: number): string =>
  typeof given === "string" ? given.slice(0, max) : "";

const whole = (given: unknown, max: number): number | null =>
  typeof given === "number" && Number.isInteger(given) && given >= 1 && given <= max ? given : null;

function readStyles(options: unknown): (SeriesTone | undefined)[] {
  const given = option(options, "styles");
  if (!Array.isArray(given)) return [];
  return given.slice(0, MAX_SERIES).map((one) => {
    const tone = choice(SERIES_TONES, one, "solid");
    return tone === "solid" ? undefined : tone;
  });
}

const readFlags = (given: unknown): boolean[] =>
  Array.isArray(given) ? given.slice(0, MAX_SERIES).map((one) => one === true) : [];

export function readOptions(options: unknown): BarOptions {
  return {
    stacked: flag(option(options, "stacked"), false),
    horizontal: flag(option(options, "horizontal"), false),
    names: readNames(options, "names"),
    showLegend: flag(option(options, "showLegend"), true),
    bySign: flag(option(options, "bySign"), false),
    showValueAxis: flag(option(options, "showValueAxis"), true),
    note: textOf(option(options, "note"), MAX_NOTE),
    form: formOf(options),
    marks: readMarks(options),
    styles: readStyles(options),
    colors: readColors(options, "colors"),
    comparedColor: ACCENTS.find((accent) => accent === option(options, "comparedColor")),
    figures: choice(FIGURES, option(options, "figures"), "columns"),
    columnsBy: choice(COLUMNS_BY, option(options, "columnsBy"), "auto"),
    order: choice(ORDERS, option(options, "order"), "given"),
    axes: readAxes(options),
    margins: readMargins(options),
    shade: choice(SHADED_DAYS, option(options, "shade"), "none"),
    fill: choice(FILLS, option(options, "fill"), "soft"),
    headline: choice(BAR_HEADLINES, option(options, "headline"), "total"),
    measures: choice(MEASURES, option(options, "measures"), "together"),
    showCompared: flag(option(options, "showCompared"), true),
    showValues: flag(option(options, "showValues"), true),
    showComparedValue: flag(option(options, "showComparedValue"), false),
    showPeriods: flag(option(options, "showPeriods"), true),
    tablePlace: choice(TABLE_PLACES, option(options, "tablePlace"), "around"),
    differences: choice(DIFFERENCES, option(options, "differences"), "both"),
    changeDecimals: decimalsOf(option(options, "changeDecimals")),
    words: readWords(options),
    goodWhen: choice(GOOD_WHEN, option(options, "goodWhen"), "neither"),
    judgeOpenPeriod: flag(option(options, "judgeOpenPeriod"), false),
    rest: choice(REST_LOOKS, option(options, "rest"), "none"),
    restName: textOf(option(options, "restName"), MAX_NAME),
    lastInFull: flag(option(options, "lastInFull"), true),
    lastIsOpen: flag(option(options, "lastIsOpen"), false),
    highlighted: readFlags(option(options, "highlighted")),
    limitMoves: flag(option(options, "limitMoves"), false),
    showParts: flag(option(options, "showParts"), true),
    showShare: flag(option(options, "showShare"), true),
    showCard: flag(option(options, "showCard"), true),
    showRank: flag(option(options, "showRank"), true),
    rows: whole(option(options, "rows"), ROWS.max) ?? ROWS.default,
  };
}
