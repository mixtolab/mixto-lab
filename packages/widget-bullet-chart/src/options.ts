/**
 * The bullet indicator options, read in the browser without Zod. The lists are the same ones the
 * schema of `index.ts` uses; `options.test.ts` checks that both give the same.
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
import { MAX_RANGES } from "./scale";

export interface BulletOptions extends ValueForm {
  /** The goal written by hand, for when the `goal` slot brings no value. */
  readonly goal: number | null;
  /** The limits of the ranges written by hand, for when the `ranges` slot brings none. */
  readonly ranges: readonly number[];
  /** Which direction is good: it orders the tone of the ranges and says when the goal is met. */
  readonly goodWhen: GoodWhen;
  /** The color of the value bar, from the theme palette. */
  readonly accent: Accent;
  /** Paint the bar with the theme's «good» color when the goal is met. */
  readonly highlightReached: boolean;
  /** Show below the drawing how much of the goal it has. */
  readonly showGoal: boolean;
  /** Show below the drawing where the scale starts and where it ends. */
  readonly showScale: boolean;
}

export const DEFAULT_OPTIONS: BulletOptions = {
  ...DEFAULT_FORM,
  goal: null,
  ranges: [],
  goodWhen: "up",
  accent: "chart1",
  highlightReached: true,
  showGoal: true,
  showScale: true,
};

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** A list of up to `MAX_RANGES` numbers, or the factory one if it brings something else. */
function rangesOf(value: unknown): readonly number[] {
  return Array.isArray(value) && value.length <= MAX_RANGES && value.every(finite)
    ? value
    : DEFAULT_OPTIONS.ranges;
}

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): BulletOptions {
  const goal = option(options, "goal");
  return {
    ...formOf(options),
    goal: finite(goal) ? goal : DEFAULT_OPTIONS.goal,
    ranges: rangesOf(option(options, "ranges")),
    goodWhen: choice(GOOD_WHEN, option(options, "goodWhen"), DEFAULT_OPTIONS.goodWhen),
    accent: choice(ACCENTS, option(options, "accent"), DEFAULT_OPTIONS.accent),
    highlightReached: flag(option(options, "highlightReached"), DEFAULT_OPTIONS.highlightReached),
    showGoal: flag(option(options, "showGoal"), DEFAULT_OPTIONS.showGoal),
    showScale: flag(option(options, "showScale"), DEFAULT_OPTIONS.showScale),
  };
}
