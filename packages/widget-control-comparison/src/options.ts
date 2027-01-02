/**
 * The options of the comparison toggle, read in the browser without Zod. The lists are the same
 * ones the schema of `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import type { PageVariableValue } from "@mixto/core";
import { choice, flag, option } from "@mixto/widgets-kit/choices";

/**
 * What it offers: not comparing, or comparing with the previous period, with the previous year or with
 * some time before, which whoever builds the page says: 52 weeks before, a year back on the same days of the
 * week (ADR 0433).
 */
export const COMPARISONS = ["none", "previous_period", "previous_year", "shift"] as const;
export type Comparison = (typeof COMPARISONS)[number];
/** What each one is offered by: one switch for each in the panel. */
export const OFFERS = {
  none: "offerNone",
  previous_period: "offerPreviousPeriod",
  previous_year: "offerPreviousYear",
  shift: "offerShift",
} as const satisfies Record<Comparison, string>;

export const SHIFT_UNITS = ["day", "week", "month", "year"] as const;
export type ShiftUnit = (typeof SHIFT_UNITS)[number];
/** The furthest a page goes back. */
export const MAX_SHIFT = 1000;

/** How the control is drawn: the choices in a row, or one switch (ADR 0297). */
export const LOOKS = ["segments", "switch"] as const;
export type Look = (typeof LOOKS)[number];
/** What the switch compares with when it is on. */
export const SWITCH_TARGETS = ["previous_year", "previous_period", "shift"] as const;
export type SwitchTarget = (typeof SWITCH_TARGETS)[number];

export interface ComparisonOptions {
  readonly offerNone: boolean;
  readonly offerPreviousPeriod: boolean;
  readonly offerPreviousYear: boolean;
  readonly offerShift: boolean;
  /** How long before «some time before» is. */
  readonly shiftAmount: number;
  readonly shiftUnit: ShiftUnit;
  readonly showLabel: boolean;
  readonly look: Look;
  readonly switchTo: SwitchTarget;
}

export const DEFAULT_OPTIONS: ComparisonOptions = {
  offerNone: true,
  offerPreviousPeriod: true,
  offerPreviousYear: true,
  offerShift: false,
  shiftAmount: 52,
  shiftUnit: "week",
  showLabel: true,
  look: "segments",
  switchTo: "previous_year",
};

const isAmount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_SHIFT;

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): ComparisonOptions {
  const offers = (key: (typeof OFFERS)[Comparison]) =>
    flag(option(options, key), DEFAULT_OPTIONS[key]);
  const amount = option(options, "shiftAmount");
  return {
    offerNone: offers("offerNone"),
    offerPreviousPeriod: offers("offerPreviousPeriod"),
    offerPreviousYear: offers("offerPreviousYear"),
    offerShift: offers("offerShift"),
    shiftAmount: isAmount(amount) ? amount : DEFAULT_OPTIONS.shiftAmount,
    shiftUnit: choice(SHIFT_UNITS, option(options, "shiftUnit"), DEFAULT_OPTIONS.shiftUnit),
    showLabel: flag(option(options, "showLabel"), DEFAULT_OPTIONS.showLabel),
    look: choice(LOOKS, option(options, "look"), DEFAULT_OPTIONS.look),
    switchTo: choice(SWITCH_TARGETS, option(options, "switchTo"), DEFAULT_OPTIONS.switchTo),
  };
}

/** The value each option writes: not comparing is `null` (the variable with nothing chosen). */
export function comparisonValue(
  choice: Comparison,
  { shiftAmount, shiftUnit }: Pick<ComparisonOptions, "shiftAmount" | "shiftUnit">,
): PageVariableValue {
  if (choice === "none") return null;
  if (choice !== "shift") return { kind: choice };
  return { kind: choice, amount: shiftAmount, unit: shiftUnit };
}
