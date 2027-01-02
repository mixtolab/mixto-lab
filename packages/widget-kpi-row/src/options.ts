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
import { type GlyphChoice, glyphOf } from "@mixto/widgets-kit/names";

/** Cap of indicators of a row: the `max` of the `values` slot. Up to version 6 they were six. */
export const MAX_INDICATORS = 12;
export const MAX_INDICATORS_BEFORE = 6;
/** Maximum length of the name the person gives an indicator. */
export const MAX_LABEL_LENGTH = 60;

/**
 * How the row looks. `row`: figures of the page's size, with their mini trend and their goal.
 * `strip`: equal cells with a small figure, its change beside it and one line under it (version 5,
 * ADR 0311). It is how a row is born since version 7 (ADR 0422).
 */
export const LOOKS = ["row", "strip"] as const;
export type RowLook = (typeof LOOKS)[number];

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
  /** The drawing beside its name, in the strip. */
  readonly icon: GlyphChoice | null;
  /** Which field of the `gap` slot says how much is over or short (its place). `null`: none. */
  readonly gap: number | null;
  readonly gapDecimals: number | null;
}

/** An indicator that is counted, not read: how many of the rows of its shape reach their goal. */
export interface CountOptions {
  readonly label: string;
  readonly icon: GlyphChoice | null;
}

export const DEFAULT_INDICATOR: IndicatorOptions = {
  label: "",
  goodWhen: "up",
  format: DEFAULT_FORM.format,
  decimals: DEFAULT_FORM.decimals,
  accent: "chart1",
  icon: null,
  gap: null,
  gapDecimals: null,
};
export const DEFAULT_COUNT: CountOptions = { label: "", icon: null };

export interface RowOptions {
  readonly look: RowLook;
  /** How many things reach their goal (`members` shape) and how many moments do (`steps`). */
  readonly members: CountOptions;
  readonly steps: CountOptions;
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
  /** The mini trends curve between their points. */
  readonly smooth: boolean;
  /** Say which dates it compares with, and judge the change with the unfinished period. */
  readonly showPeriods: boolean;
  readonly judgeOpenPeriod: boolean;
  /** Write next to the change the value it compares with. */
  readonly showComparedValue: boolean;
}

export const DEFAULT_OPTIONS: RowOptions = {
  look: "strip",
  members: DEFAULT_COUNT,
  steps: DEFAULT_COUNT,
  indicators: [],
  abbreviate: DEFAULT_FORM.abbreviate,
  showChange: true,
  dividers: true,
  highlightFirst: true,
  showTrend: true,
  smooth: true,
  showPeriods: true,
  judgeOpenPeriod: false,
  showComparedValue: true,
};

const labelOf = (given: unknown): string => {
  const label = option(given, "label");
  return typeof label === "string" ? label : "";
};

const readCount = (given: unknown): CountOptions => ({
  label: labelOf(given),
  icon: glyphOf(option(given, "icon")),
});

function readIndicator(given: unknown): IndicatorOptions {
  const gap = option(given, "gap");
  return {
    label: labelOf(given),
    goodWhen: choice(GOOD_WHEN, option(given, "goodWhen"), DEFAULT_INDICATOR.goodWhen),
    format: choice(FORMATS, option(given, "format"), DEFAULT_INDICATOR.format),
    decimals: decimalsOf(option(given, "decimals")),
    accent: choice(ACCENTS, option(given, "accent"), DEFAULT_INDICATOR.accent),
    icon: glyphOf(option(given, "icon")),
    gapDecimals: decimalsOf(option(given, "gapDecimals")),
    gap:
      typeof gap === "number" && Number.isInteger(gap) && gap >= 0 && gap < MAX_INDICATORS
        ? gap
        : null,
  };
}

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): RowOptions {
  const indicators = option(options, "indicators");
  return {
    look: choice(LOOKS, option(options, "look"), DEFAULT_OPTIONS.look),
    members: readCount(option(options, "members")),
    steps: readCount(option(options, "steps")),
    indicators: Array.isArray(indicators)
      ? indicators.slice(0, MAX_INDICATORS).map(readIndicator)
      : DEFAULT_OPTIONS.indicators,
    abbreviate: choice(ABBREVIATE, option(options, "abbreviate"), DEFAULT_OPTIONS.abbreviate),
    showChange: flag(option(options, "showChange"), DEFAULT_OPTIONS.showChange),
    dividers: flag(option(options, "dividers"), DEFAULT_OPTIONS.dividers),
    highlightFirst: flag(option(options, "highlightFirst"), DEFAULT_OPTIONS.highlightFirst),
    showTrend: flag(option(options, "showTrend"), DEFAULT_OPTIONS.showTrend),
    smooth: flag(option(options, "smooth"), DEFAULT_OPTIONS.smooth),
    showPeriods: flag(option(options, "showPeriods"), DEFAULT_OPTIONS.showPeriods),
    judgeOpenPeriod: flag(option(options, "judgeOpenPeriod"), DEFAULT_OPTIONS.judgeOpenPeriod),
    showComparedValue: flag(
      option(options, "showComparedValue"),
      DEFAULT_OPTIONS.showComparedValue,
    ),
  };
}
