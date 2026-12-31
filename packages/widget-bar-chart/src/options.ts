/**
 * The bar options, read in the browser without Zod. The lists are the same ones the schema of
 * `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import {
  type Accent,
  choice,
  DIFFERENCES,
  type Differences,
  FIGURES,
  type Figures,
  flag,
  formOf,
  GOOD_WHEN,
  type GoodWhen,
  HEADLINES,
  MEASURES,
  type Measures,
  option,
  type ValueForm,
} from "@mixto/widgets-kit/choices";
import { SHADED_DAYS, type ShadedDays } from "@mixto/widgets-kit/columns";
import { COLUMN_LEVELS } from "@mixto/widgets-kit/gathered";
import {
  MAX_MARK_LABEL,
  MAX_SERIES,
  type Marks,
  readColors,
  readMarks,
  readNames,
  SERIES_TONES,
  type SeriesTone,
} from "@mixto/widgets-kit/series";

export { DIFFERENCES, FIGURES, MAX_SERIES, MEASURES, SHADED_DAYS };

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
/** The names whoever builds the page writes: that of the comparison and that of the others. */
export const MAX_NAME = MAX_MARK_LABEL;
/** Maximum length of the title of an axis. */
export const MAX_AXIS_TITLE = 60;
/** How many rows of bars that lie are seen before asking for the others. */
export const ROWS = { default: 12, max: 100 } as const;

export interface BarOptions {
  /** The series one on top of another, instead of side by side. */
  readonly stacked: boolean;
  /** The bars sideways: the categories from top to bottom (a ranking). */
  readonly horizontal: boolean;
  /** The name of each series, in the order of `values`. Empty: that of its column. */
  readonly names: readonly string[];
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
  /** On an axis at the side, or each one with its bar. */
  readonly figures: Figures;
  readonly columnsBy: ColumnsBy;
  readonly order: Order;
  /** How far the value axis goes at least; `null`, what its values take. */
  readonly axisMin: number | null;
  readonly axisMax: number | null;
  /** What each axis is called; empty, nothing. */
  readonly valueTitle: string;
  readonly categoryTitle: string;
  /** The names, or the dates, written along their axis. */
  readonly showCategories: boolean;
  /** The lines of the value axis, behind the bars. */
  readonly gridLines: boolean;
  /** Which days of the week are told apart behind the bars. */
  readonly shade: ShadedDays;
  readonly fill: Fill;
  readonly headline: BarHeadline;
  readonly measures: Measures;
  readonly showCompared: boolean;
  /** What the comparison is called; empty, what it is: the previous year, some dates. */
  readonly comparedName: string;
  /** Say which dates it compares with. */
  readonly showPeriods: boolean;
  /** The rows of figures: how much each bar is, and how much what it goes against. */
  readonly showValues: boolean;
  readonly showComparedValue: boolean;
  readonly differences: Differences;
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
  readonly showShare: boolean;
  readonly rows: number;
}

const textOf = (given: unknown, max: number): string =>
  typeof given === "string" ? given.slice(0, max) : "";

const numberOf = (given: unknown): number | null =>
  typeof given === "number" && Number.isFinite(given) ? given : null;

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
    figures: choice(FIGURES, option(options, "figures"), "columns"),
    columnsBy: choice(COLUMNS_BY, option(options, "columnsBy"), "auto"),
    order: choice(ORDERS, option(options, "order"), "given"),
    axisMin: numberOf(option(options, "axisMin")),
    axisMax: numberOf(option(options, "axisMax")),
    valueTitle: textOf(option(options, "valueTitle"), MAX_AXIS_TITLE).trim(),
    categoryTitle: textOf(option(options, "categoryTitle"), MAX_AXIS_TITLE).trim(),
    showCategories: flag(option(options, "showCategories"), true),
    gridLines: flag(option(options, "gridLines"), true),
    shade: choice(SHADED_DAYS, option(options, "shade"), "none"),
    fill: choice(FILLS, option(options, "fill"), "soft"),
    headline: choice(BAR_HEADLINES, option(options, "headline"), "total"),
    measures: choice(MEASURES, option(options, "measures"), "together"),
    showCompared: flag(option(options, "showCompared"), true),
    comparedName: textOf(option(options, "comparedName"), MAX_NAME),
    showValues: flag(option(options, "showValues"), true),
    showComparedValue: flag(option(options, "showComparedValue"), false),
    showPeriods: flag(option(options, "showPeriods"), true),
    differences: choice(DIFFERENCES, option(options, "differences"), "both"),
    goodWhen: choice(GOOD_WHEN, option(options, "goodWhen"), "neither"),
    judgeOpenPeriod: flag(option(options, "judgeOpenPeriod"), false),
    rest: choice(REST_LOOKS, option(options, "rest"), "none"),
    restName: textOf(option(options, "restName"), MAX_NAME),
    lastInFull: flag(option(options, "lastInFull"), true),
    lastIsOpen: flag(option(options, "lastIsOpen"), false),
    highlighted: readFlags(option(options, "highlighted")),
    limitMoves: flag(option(options, "limitMoves"), false),
    showShare: flag(option(options, "showShare"), true),
    rows: whole(option(options, "rows"), ROWS.max) ?? ROWS.default,
  };
}
