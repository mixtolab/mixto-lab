/**
 * The options of a value in its range, read in the browser without Zod. The lists are the same ones the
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
  MAX_WORD,
  option,
  type ValueForm,
} from "@mixto/widgets-kit/choices";
import { MAX_ZONES, STATES, type ZoneAsked } from "./zones";

/**
 * How it is drawn: along its dates, on one scale, or as the bullet of version 1. `auto`: along its
 * dates if it has them and there is room. With a name per row, each one goes on its own line.
 */
export const DRAWINGS = ["auto", "path", "scale", "plain"] as const;
export type Drawing = (typeof DRAWINGS)[number];

/** Which zones are painted. */
export const TINTS = ["good", "all", "none"] as const;
export type Tint = (typeof TINTS)[number];

/** Where the figures of each date go. */
export const FIGURES = ["table", "none"] as const;
export type FiguresPlace = (typeof FIGURES)[number];

/** In which order the names go: by how far out of their range, by name, or as they came. */
export const ORDERS = ["out", "name", "given"] as const;
export type Order = (typeof ORDERS)[number];

/** Which names are seen. */
export const SHOWN = ["all", "out"] as const;
export type Shown = (typeof SHOWN)[number];

export const MIN_LIMIT = 1;
export const MAX_LIMIT = 100;
export const DEFAULT_LIMIT = 20;

export interface BulletOptions extends ValueForm {
  readonly form: Drawing;
  /** From where to where each zone goes, what it is called and whether it is good to be in it. */
  readonly zones: readonly ZoneAsked[];
  readonly tint: Tint;
  /** Fill what is between the value and the edge of its range when it is out of it. */
  readonly fillOut: boolean;
  /** Draw it in the color of what is wrong while it is out of its range. */
  readonly redOut: boolean;
  /** Mark the date that was the furthest from its range. */
  readonly showFarthest: boolean;
  readonly order: Order;
  readonly shown: Shown;
  /** How many names are seen before asking for the rest. */
  readonly limit: number;
  readonly showSummary: boolean;
  readonly figures: FiguresPlace;
  /** Say how much is missing to be in its range again. */
  readonly showBack: boolean;
  readonly showCard: boolean;
  /** The goal written by hand, for when the `goal` slot brings no value. */
  readonly goal: number | null;
  /** Up to where the scale goes, at least; `null`, as far as its figures and its zones need. */
  readonly scaleTo: number | null;
  /**
   * Which direction is good: with a single limit, which side of it. In the bullet, the tone of its
   * ranges and when the goal is met.
   */
  readonly goodWhen: GoodWhen;
  /** The color of the value, from the theme palette. */
  readonly accent: Accent;
  /** Paint the bar with the theme's «good» color when the goal is met. */
  readonly highlightReached: boolean;
  /** Show the goal: its mark or, under the bullet, how much of it there is. */
  readonly showGoal: boolean;
  /** Write the limits or, under the bullet, where its scale starts and ends. */
  readonly showScale: boolean;
}

export const DEFAULT_OPTIONS: BulletOptions = {
  ...DEFAULT_FORM,
  form: "auto",
  zones: [],
  tint: "good",
  fillOut: true,
  redOut: true,
  showFarthest: true,
  order: "out",
  shown: "all",
  limit: DEFAULT_LIMIT,
  showSummary: true,
  figures: "table",
  showBack: true,
  showCard: true,
  goal: null,
  scaleTo: null,
  goodWhen: "up",
  accent: "chart1",
  highlightReached: true,
  showGoal: true,
  showScale: true,
};

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const limitOf = (value: unknown): number =>
  Number.isInteger(value) && Number(value) >= MIN_LIMIT && Number(value) <= MAX_LIMIT
    ? Number(value)
    : DEFAULT_LIMIT;

/** The zones that can be read, each one with what it says. */
function zonesOf(value: unknown): readonly ZoneAsked[] {
  if (!Array.isArray(value)) return DEFAULT_OPTIONS.zones;
  return value.slice(0, MAX_ZONES).map((one: unknown): ZoneAsked => {
    const [name, from] = [option(one, "name"), option(one, "from")];
    return {
      name: typeof name === "string" ? name.slice(0, MAX_WORD) : "",
      from: finite(from) ? from : null,
      is: choice(STATES, option(one, "is"), "good"),
    };
  });
}

/**
 * The options the viewer delivers already validated, with their factory value if something were
 * missing.
 */
export function readOptions(options: unknown): BulletOptions {
  const [goal, scaleTo] = [option(options, "goal"), option(options, "scaleTo")];
  const one = <T extends string>(list: readonly T[], key: keyof BulletOptions & string) =>
    choice(list, option(options, key), DEFAULT_OPTIONS[key] as T);
  const yes = (key: keyof BulletOptions & string) =>
    flag(option(options, key), DEFAULT_OPTIONS[key] === true);
  return {
    ...formOf(options),
    form: one(DRAWINGS, "form"),
    zones: zonesOf(option(options, "zones")),
    tint: one(TINTS, "tint"),
    fillOut: yes("fillOut"),
    redOut: yes("redOut"),
    showFarthest: yes("showFarthest"),
    order: one(ORDERS, "order"),
    shown: one(SHOWN, "shown"),
    limit: limitOf(option(options, "limit")),
    showSummary: yes("showSummary"),
    figures: one(FIGURES, "figures"),
    showBack: yes("showBack"),
    showCard: yes("showCard"),
    goal: finite(goal) ? goal : DEFAULT_OPTIONS.goal,
    scaleTo: finite(scaleTo) ? scaleTo : DEFAULT_OPTIONS.scaleTo,
    goodWhen: one(GOOD_WHEN, "goodWhen"),
    accent: one(ACCENTS, "accent"),
    highlightReached: yes("highlightReached"),
    showGoal: yes("showGoal"),
    showScale: yes("showScale"),
  };
}
