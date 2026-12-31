/**
 * What is known of a goal with the figures at hand (ADR 0367): how much is done, how much is missing
 * and, with dates, what was expected by now and where it ends if it goes on like this. It says
 * nothing of what the figures are about, and what they do not prove is not said.
 */
import { decimalsIn, toDecimals } from "@mixto/widgets-kit/columns";

/** What a goal is: something to get to, or something not to go over. */
export const TARGETS = ["reach", "limit"] as const;
export type Target = (typeof TARGETS)[number];

/** From what the close is estimated: all that has been seen, its last three dates, or nothing. */
export const CLOSES = ["average", "last", "none"] as const;
export type Close = (typeof CLOSES)[number];

/** How many dates the short pace looks at, and the fewest that make one. */
const RECENT = 3;

export interface GoalAsked {
  /** One per date; `null`, it did not come, or it is still to come. */
  readonly values: readonly (number | null)[];
  /** The goal of each date, if each has its own; if not, `null` and it is `goal`. */
  readonly goals: readonly (number | null)[] | null;
  readonly goal: number | null;
  readonly target: Target;
  readonly close: Close;
}

/** A figure against its goal, without any date. */
export interface Standing {
  readonly done: number;
  readonly goal: number;
  /** What part of the goal is done. */
  readonly share: number;
  /** How much is missing; under zero, how much is over. */
  readonly missing: number;
  readonly met: boolean;
}

export function standingOf(
  done: number | null,
  goal: number | null,
  target: Target,
): Standing | null {
  if (done === null || goal === null || goal <= 0) return null;
  return {
    done,
    goal,
    share: done / goal,
    missing: toDecimals(goal - done, decimalsIn([goal, done])),
    met: target === "limit" ? done <= goal : done >= goal,
  };
}

/** Where it ends if it goes on like this. */
export interface Estimate {
  readonly close: number;
  /** With the slowest and the fastest three dates in a row so far; `null`, there are too few. */
  readonly range: { readonly low: number; readonly high: number } | null;
  /** What each date adds, one per date still to come. */
  readonly each: readonly number[];
  /** Where it gets to the goal, counted in dates from the first one; `null`, it does not. */
  readonly crosses: number | null;
}

/** Figures that add up along their dates. */
export interface Run extends Standing {
  /** How many dates there are, and how many of them already have a figure. */
  readonly count: number;
  readonly passed: number;
  /** What there was at the end of each date that passed. */
  readonly run: readonly number[];
  /** What was expected at the end of each date, of all of them. */
  readonly even: readonly number[];
  /** How much of the goal is of each date: the same all of them, unless the data says otherwise. */
  readonly weights: readonly number[];
  readonly estimate: Estimate | null;
}

const sum = (values: readonly number[]) => values.reduce((all, value) => all + value, 0);

/** How many dates there are up to the last one with a figure. */
export const passedOf = (values: readonly (number | null)[]): number =>
  values.findLastIndex((value) => value !== null) + 1;

export function runOf({ values, goals, goal: given, target, close }: GoalAsked): Run | null {
  const count = values.length;
  const passed = passedOf(values);
  if (passed === 0) return null;
  const decimals = decimalsIn([...values, ...(goals ?? [])]);
  const tidy = (value: number) => toDecimals(value, decimals);
  // A date without a figure brought nothing: the days the shop is closed.
  const made = values.slice(0, passed).map((value) => value ?? 0);
  const own = goals?.map((value) => value ?? 0) ?? null;
  const goal = own === null ? given : tidy(sum(own));
  const standing = standingOf(tidy(sum(made)), goal, target);
  if (standing === null) return null;
  const weights = own ?? values.map(() => standing.goal / count);

  let total = 0;
  const run = made.map((value) => {
    total += value;
    return tidy(total);
  });
  let expected = 0;
  const even = weights.map((weight, at) => {
    expected += weight;
    return at === count - 1 ? standing.goal : expected;
  });
  return {
    ...standing,
    count,
    passed,
    run,
    even,
    weights,
    estimate: estimateOf({ made, weights, standing, close }),
  };
}

/**
 * What some dates in a row had to bring, from what was missing when they started. From now on, what
 * is missing today.
 */
export function neededIn({ weights, run, passed, goal }: Run, from: number, to: number): number {
  const seen = Math.min(from, passed);
  const missing = Math.max(0, goal - (run[seen - 1] ?? 0));
  const left = sum(weights.slice(seen));
  return left > 0 ? (missing * sum(weights.slice(from, to + 1))) / left : 0;
}

/** How much was made for each part of the goal that was due in some dates. */
const rateOf = (made: readonly number[], weights: readonly number[], from: number, to: number) => {
  const due = sum(weights.slice(from, to));
  return due > 0 ? sum(made.slice(from, to)) / due : null;
};

function estimateOf({
  made,
  weights,
  standing,
  close,
}: {
  made: readonly number[];
  weights: readonly number[];
  standing: Standing;
  close: Close;
}): Estimate | null {
  const passed = made.length;
  const coming = weights.slice(passed);
  // With one or two dates there is no pace yet: the first day of a month would say the whole of it.
  if (close === "none" || coming.length === 0 || passed < RECENT) return null;
  const rate = rateOf(made, weights, close === "last" ? passed - RECENT : 0, passed);
  if (rate === null) return null;
  const left = sum(coming);
  const at = (one: number) => standing.done + one * left;
  const three = Array.from({ length: passed - RECENT + 1 }, (_, from) =>
    rateOf(made, weights, from, from + RECENT),
  ).filter((one) => one !== null);
  const each = coming.map((weight) => weight * rate);
  const end = at(rate);
  return {
    close: end,
    range: three.length > 1 ? { low: at(Math.min(...three)), high: at(Math.max(...three)) } : null,
    each,
    crosses:
      standing.done < standing.goal && end > standing.goal
        ? passed + crossing(each, standing.goal - standing.done)
        : null,
  };
}

/** How many dates it takes to add up to `missing`, with the part of the last one. */
function crossing(each: readonly number[], missing: number): number {
  let left = missing;
  for (const [at, one] of each.entries()) {
    if (one > 0 && one >= left) return at + left / one;
    left -= one;
  }
  return each.length;
}

/** Figures that are looked at one by one: an average, a share. */
export interface Level extends Standing {
  readonly count: number;
  readonly passed: number;
  /** The goal of each date. */
  readonly goals: readonly (number | null)[];
  /** Whether each date met its own; `null`, it has no figure or no goal. */
  readonly hits: readonly (boolean | null)[];
  readonly reached: number;
  /** How many of them could be looked at. */
  readonly looked: number;
}

export function levelOf({
  values,
  goals: own,
  goal,
  target,
}: Omit<GoalAsked, "close">): Level | null {
  const passed = passedOf(values);
  const goals = own ?? values.map(() => goal);
  const standing = standingOf(values[passed - 1] ?? null, goals[passed - 1] ?? null, target);
  if (standing === null) return null;
  const hits = values.map((value, at) => standingOf(value, goals[at] ?? null, target)?.met ?? null);
  return {
    ...standing,
    count: values.length,
    passed,
    goals,
    hits,
    reached: hits.filter((hit) => hit === true).length,
    looked: hits.filter((hit) => hit !== null).length,
  };
}
