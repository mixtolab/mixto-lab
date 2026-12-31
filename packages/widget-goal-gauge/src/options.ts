/**
 * The options of a goal, read in the browser without Zod. The lists are the same ones the schema of
 * `index.ts` uses; `options.test.ts` checks that both give the same.
 */
import {
  ACCENTS,
  type Accent,
  choice,
  DEFAULT_FORM,
  flag,
  formOf,
  MAX_WORD,
  option,
  type ValueForm,
} from "@mixto/widgets-kit/choices";
import { CLOSES, type Close, TARGETS, type Target } from "./pace";
import { UNTIL, type Until } from "./steps";

/**
 * How it is drawn: along its dates, in one bar, in an arc, or in the thin arc of version 1. `auto`:
 * along its dates if it has them and there is room.
 */
export const DRAWINGS = ["auto", "path", "band", "arc", "plain"] as const;
export type Drawing = (typeof DRAWINGS)[number];

/** What the goal of a row is of: of its date, or of all of them. */
export const GOAL_ROWS = ["auto", "each", "whole"] as const;
export type GoalRows = (typeof GOAL_ROWS)[number];

/** What is said the largest: the figure, or how much of the goal it is. */
export const LEADS = ["value", "share"] as const;
export type Lead = (typeof LEADS)[number];

/** Where the figures of each date go. */
export const FIGURES = ["table", "axis", "none"] as const;
export type FiguresPlace = (typeof FIGURES)[number];

export interface GoalOptions extends ValueForm {
  readonly form: Drawing;
  /** Fill what is under the line, and the distance to an even pace. */
  readonly fill: boolean;
  /** The goal written by hand, for when the `goal` slot brings no value. */
  readonly goal: number | null;
  /** What the goal is called; empty, as the widget says it in each language. */
  readonly goalName: string;
  readonly target: Target;
  readonly goalRows: GoalRows;
  readonly until: Until;
  readonly showPace: boolean;
  readonly close: Close;
  readonly showRange: boolean;
  readonly showSummary: boolean;
  readonly lead: Lead;
  readonly figures: FiguresPlace;
  readonly showCard: boolean;
  /** Show, inside or under an arc, the value and its goal. */
  readonly showValue: boolean;
  /** The color of what is done, from the theme palette. */
  readonly accent: Accent;
  /** Paint what is done with the theme's «good» color when the goal is met. */
  readonly highlightReached: boolean;
}

export const DEFAULT_OPTIONS: GoalOptions = {
  ...DEFAULT_FORM,
  form: "auto",
  fill: true,
  goal: null,
  goalName: "",
  target: "reach",
  goalRows: "auto",
  until: "auto",
  showPace: true,
  close: "average",
  showRange: true,
  showSummary: true,
  lead: "value",
  figures: "table",
  showCard: true,
  showValue: true,
  accent: "chart1",
  highlightReached: true,
};

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): GoalOptions {
  const goal = option(options, "goal");
  const name = option(options, "goalName");
  const one = <T extends string>(list: readonly T[], key: keyof GoalOptions & string) =>
    choice(list, option(options, key), DEFAULT_OPTIONS[key] as T);
  const yes = (key: keyof GoalOptions & string) =>
    flag(option(options, key), DEFAULT_OPTIONS[key] === true);
  return {
    ...formOf(options),
    form: one(DRAWINGS, "form"),
    fill: yes("fill"),
    goal: typeof goal === "number" && Number.isFinite(goal) ? goal : DEFAULT_OPTIONS.goal,
    goalName: typeof name === "string" ? name.trim().slice(0, MAX_WORD) : "",
    target: one(TARGETS, "target"),
    goalRows: one(GOAL_ROWS, "goalRows"),
    until: one(UNTIL, "until"),
    showPace: yes("showPace"),
    close: one(CLOSES, "close"),
    showRange: yes("showRange"),
    showSummary: yes("showSummary"),
    lead: one(LEADS, "lead"),
    figures: one(FIGURES, "figures"),
    showCard: yes("showCard"),
    showValue: yes("showValue"),
    accent: one(ACCENTS, "accent"),
    highlightReached: yes("highlightReached"),
  };
}
