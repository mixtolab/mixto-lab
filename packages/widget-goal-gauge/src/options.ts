/**
 * The gauge options, read in the browser without Zod. The lists are the same ones the schema of
 * `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import {
  ACCENTS,
  type Accent,
  choice,
  DEFAULT_FORM,
  flag,
  formOf,
  option,
  type ValueForm,
} from "@mixto/widgets-kit/choices";

export interface GaugeOptions extends ValueForm {
  /** The goal written by hand, for when the `goal` slot brings no value. */
  readonly goal: number | null;
  /** Show below the arc the value and its goal. */
  readonly showValue: boolean;
  /** The arc color, from the theme palette. */
  readonly accent: Accent;
  /** Paint the arc with the theme's «good» color when the goal is met. */
  readonly highlightReached: boolean;
}

export const DEFAULT_OPTIONS: GaugeOptions = {
  ...DEFAULT_FORM,
  goal: null,
  showValue: true,
  accent: "chart1",
  highlightReached: true,
};

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): GaugeOptions {
  const goal = option(options, "goal");
  return {
    ...formOf(options),
    goal: typeof goal === "number" && Number.isFinite(goal) ? goal : DEFAULT_OPTIONS.goal,
    showValue: flag(option(options, "showValue"), DEFAULT_OPTIONS.showValue),
    accent: choice(ACCENTS, option(options, "accent"), DEFAULT_OPTIONS.accent),
    highlightReached: flag(option(options, "highlightReached"), DEFAULT_OPTIONS.highlightReached),
  };
}
