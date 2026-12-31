/**
 * The card options, read in the browser without Zod. The lists are the same ones the schema of
 * `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import {
  ACCENTS,
  type Accent,
  choice,
  DEFAULT_FORM,
  flag,
  formOf,
  GOOD_WHEN,
  type GoodWhen,
  option,
  type ValueForm,
} from "@mixto/widgets-kit/choices";

export interface CardOptions extends ValueForm {
  /** Which direction of the change is good: it defines its color. */
  readonly goodWhen: GoodWhen;
  /** Show the change, the goal and the sparkline when their data is there. */
  readonly showChange: boolean;
  readonly showGoal: boolean;
  readonly showTrend: boolean;
  /** The sparkline curves between its points. */
  readonly smooth: boolean;
  /** Say which dates it compares with, and judge the change with the unfinished period. */
  readonly showPeriods: boolean;
  readonly judgeOpenPeriod: boolean;
  /** Write next to the change the value it compares with. */
  readonly showComparedValue: boolean;
  /** The color of the sparkline dot, from the theme palette. */
  readonly accent: Accent;
}

export const DEFAULT_OPTIONS: CardOptions = {
  ...DEFAULT_FORM,
  goodWhen: "up",
  showChange: true,
  showGoal: true,
  showTrend: true,
  smooth: true,
  showPeriods: true,
  judgeOpenPeriod: false,
  showComparedValue: true,
  accent: "chart1",
};

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): CardOptions {
  return {
    ...formOf(options),
    goodWhen: choice(GOOD_WHEN, option(options, "goodWhen"), DEFAULT_OPTIONS.goodWhen),
    showChange: flag(option(options, "showChange"), DEFAULT_OPTIONS.showChange),
    showGoal: flag(option(options, "showGoal"), DEFAULT_OPTIONS.showGoal),
    showTrend: flag(option(options, "showTrend"), DEFAULT_OPTIONS.showTrend),
    smooth: flag(option(options, "smooth"), DEFAULT_OPTIONS.smooth),
    showPeriods: flag(option(options, "showPeriods"), DEFAULT_OPTIONS.showPeriods),
    judgeOpenPeriod: flag(option(options, "judgeOpenPeriod"), DEFAULT_OPTIONS.judgeOpenPeriod),
    showComparedValue: flag(
      option(options, "showComparedValue"),
      DEFAULT_OPTIONS.showComparedValue,
    ),
    accent: choice(ACCENTS, option(options, "accent"), DEFAULT_OPTIONS.accent),
  };
}
