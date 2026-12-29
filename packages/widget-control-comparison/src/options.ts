/**
 * The options of the comparison toggle, read in the browser without Zod. The lists are the same
 * ones the schema of `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import type { PageVariableValue } from "@mixto/core";
import { choice, flag, option } from "@mixto/widgets-kit/choices";

/**
 * What it offers: not comparing, or comparing with the previous period or with the previous year.
 */
export const COMPARISONS = ["none", "previous_period", "previous_year"] as const;
export type Comparison = (typeof COMPARISONS)[number];

/** How the control is drawn: the choices in a row, or one switch (ADR 0297). */
export const LOOKS = ["segments", "switch"] as const;
export type Look = (typeof LOOKS)[number];
/** What the switch compares with when it is on. */
export const SWITCH_TARGETS = ["previous_year", "previous_period"] as const;
export type SwitchTarget = (typeof SWITCH_TARGETS)[number];

export interface ComparisonOptions {
  /** Which ones it offers, in the order of `COMPARISONS`. */
  readonly choices: readonly Comparison[];
  readonly showLabel: boolean;
  readonly look: Look;
  readonly switchTo: SwitchTarget;
}

export const DEFAULT_OPTIONS: ComparisonOptions = {
  choices: COMPARISONS,
  showLabel: true,
  look: "segments",
  switchTo: "previous_year",
};

function choicesOf(value: unknown): readonly Comparison[] {
  if (!Array.isArray(value) || value.length === 0) return DEFAULT_OPTIONS.choices;
  const choices = value.filter((item): item is Comparison => COMPARISONS.some((c) => c === item));
  return choices.length === value.length ? choices : DEFAULT_OPTIONS.choices;
}

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): ComparisonOptions {
  return {
    choices: choicesOf(option(options, "choices")),
    showLabel: flag(option(options, "showLabel"), DEFAULT_OPTIONS.showLabel),
    look: choice(LOOKS, option(options, "look"), DEFAULT_OPTIONS.look),
    switchTo: choice(SWITCH_TARGETS, option(options, "switchTo"), DEFAULT_OPTIONS.switchTo),
  };
}

/** The value each option writes: not comparing is `null` (the variable with nothing chosen). */
export function comparisonValue(choice: Comparison): PageVariableValue {
  return choice === "none" ? null : { kind: choice };
}
