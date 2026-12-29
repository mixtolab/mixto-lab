/**
 * The row options, read in the browser without Zod. The lists are the same ones the schema of
 * `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import {
  ABBREVIATE,
  type Abbreviate,
  ACCENTS,
  type Accent,
  choice,
  DEFAULT_FORM,
  decimalsOf,
  FORMATS,
  type FormatChoice,
  flag,
  GOOD_WHEN,
  type GoodWhen,
  option,
} from "@mixto/widgets-kit/choices";

/** Cap of indicators of a row: the `max` of the `values` slot. */
export const MAX_INDICATORS = 6;
/** Maximum length of the name the person gives an indicator. */
export const MAX_LABEL_LENGTH = 60;

/** What the person adjusts of an indicator. They go in the order of the `values` slot. */
export interface IndicatorOptions {
  /** Its name. Empty: that of its column. */
  readonly label: string;
  readonly goodWhen: GoodWhen;
  readonly format: FormatChoice;
  /** `null`: those of the column. */
  readonly decimals: number | null;
  /** The color of the dot of its mini trend, from the theme palette. */
  readonly accent: Accent;
}

export const DEFAULT_INDICATOR: IndicatorOptions = {
  label: "",
  goodWhen: "up",
  format: DEFAULT_FORM.format,
  decimals: DEFAULT_FORM.decimals,
  accent: "chart1",
};

export interface RowOptions {
  readonly indicators: readonly IndicatorOptions[];
  readonly abbreviate: Abbreviate;
  /** Show the change of each indicator that has something to compare with. */
  readonly showChange: boolean;
  /** A line between one indicator and the next. */
  readonly dividers: boolean;
  /** The first indicator leads the row, larger (version 4). */
  readonly highlightFirst: boolean;
  /** Draw how each value is coming along, if the page brings its `trend` shape. */
  readonly showTrend: boolean;
  /** Say which dates it compares with, and judge the change with the unfinished period. */
  readonly showPeriods: boolean;
  readonly judgeOpenPeriod: boolean;
  /** Write next to the change the value it compares with. */
  readonly showComparedValue: boolean;
}

export const DEFAULT_OPTIONS: RowOptions = {
  indicators: [],
  abbreviate: DEFAULT_FORM.abbreviate,
  showChange: true,
  dividers: true,
  highlightFirst: true,
  showTrend: true,
  showPeriods: true,
  judgeOpenPeriod: false,
  showComparedValue: true,
};

function readIndicator(given: unknown): IndicatorOptions {
  const label = option(given, "label");
  return {
    label: typeof label === "string" ? label : DEFAULT_INDICATOR.label,
    goodWhen: choice(GOOD_WHEN, option(given, "goodWhen"), DEFAULT_INDICATOR.goodWhen),
    format: choice(FORMATS, option(given, "format"), DEFAULT_INDICATOR.format),
    decimals: decimalsOf(option(given, "decimals")),
    accent: choice(ACCENTS, option(given, "accent"), DEFAULT_INDICATOR.accent),
  };
}

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): RowOptions {
  const indicators = option(options, "indicators");
  return {
    indicators: Array.isArray(indicators)
      ? indicators.slice(0, MAX_INDICATORS).map(readIndicator)
      : DEFAULT_OPTIONS.indicators,
    abbreviate: choice(ABBREVIATE, option(options, "abbreviate"), DEFAULT_OPTIONS.abbreviate),
    showChange: flag(option(options, "showChange"), DEFAULT_OPTIONS.showChange),
    dividers: flag(option(options, "dividers"), DEFAULT_OPTIONS.dividers),
    highlightFirst: flag(option(options, "highlightFirst"), DEFAULT_OPTIONS.highlightFirst),
    showTrend: flag(option(options, "showTrend"), DEFAULT_OPTIONS.showTrend),
    showPeriods: flag(option(options, "showPeriods"), DEFAULT_OPTIONS.showPeriods),
    judgeOpenPeriod: flag(option(options, "judgeOpenPeriod"), DEFAULT_OPTIONS.judgeOpenPeriod),
    showComparedValue: flag(
      option(options, "showComparedValue"),
      DEFAULT_OPTIONS.showComparedValue,
    ),
  };
}
