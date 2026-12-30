/**
 * What is said of several things that have a goal each (ADR 0311): how many reached it, how many
 * times in a row, which week was the lowest. It is counted with the numbers as they come, never with
 * their text, and only with whole rows: a thing without a value or without a goal does not count.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { goalProgress, slotIndex, toNumber, type Writers } from "./numbers";

/** From which share of its goal a thing is close to it. */
export const CLOSE_FROM = 0.95;

/** One thing at one moment: what it made, what it had to make and how much of it that is. */
export interface GoalStep {
  /** The row of the result it comes from. */
  readonly row: number;
  readonly value: number;
  readonly goal: number;
  readonly share: number;
}

/**
 * Can the values of this result be set against their goals? Not if the two are in different
 * currencies or units (ADR 0324): there is no rate here, and the gap would say nothing.
 */
export function goalComparable(result: WidgetResult, comparable: Writers["comparable"]): boolean {
  return comparable(
    result.columns[slotIndex(result, "value")],
    result.columns[slotIndex(result, "goal")],
  );
}

/** What cannot be added: a figure that is a proportion, or that counts or picks over its rows. */
const NOT_ADDED: ReadonlySet<string> = new Set(["avg", "count_distinct", "min", "max"]);

/** Does adding two of these figures, or their gaps, give a figure of the same thing? */
export function addsUp(column: WidgetColumn | undefined): boolean {
  if (column === undefined) return true;
  return (
    column.format !== "percent" &&
    column.divided !== true &&
    (column.agg === undefined || !NOT_ADDED.has(column.agg))
  );
}

/**
 * The rows of a result with a value and a goal, in the order they come. None if the two cannot be
 * compared: whoever draws asks `goalComparable` to say why.
 */
export function goalSteps(
  result: WidgetResult,
  comparable: Writers["comparable"],
): readonly GoalStep[] {
  if (!goalComparable(result, comparable)) return [];
  const valueAt = slotIndex(result, "value");
  const goalAt = slotIndex(result, "goal");
  if (valueAt < 0 || goalAt < 0) return [];
  return result.rows.flatMap((cells, row) => {
    if (row === result.restRow) return [];
    const value = toNumber(cells[valueAt]);
    const goal = toNumber(cells[goalAt]);
    const share = goalProgress(value, goal);
    return value === null || goal === null || share === null ? [] : [{ row, value, goal, share }];
  });
}

export const reaches = (step: GoalStep): boolean => step.share >= 1;

/** The steps in the order of the dates of the `axis` slot; as they come if some is not a date. */
export function inTime(result: WidgetResult, steps: readonly GoalStep[]): readonly GoalStep[] {
  const axisAt = slotIndex(result, "axis");
  if (axisAt < 0) return steps;
  const dated = steps.map((step) => ({
    step,
    time: Date.parse(String(result.rows[step.row]?.[axisAt])),
  }));
  return dated.some(({ time }) => Number.isNaN(time))
    ? steps
    : dated.sort((a, b) => a.time - b.time).map(({ step }) => step);
}

/** How many of the last ones, without a break, did the same as the last: reach it or not. */
export function streak(steps: readonly GoalStep[]): { reached: boolean; length: number } {
  const last = steps.at(-1);
  if (last === undefined) return { reached: false, length: 0 };
  const reached = reaches(last);
  let length = 0;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step === undefined || reaches(step) !== reached) break;
    length += 1;
  }
  return { reached, length };
}

const DAY_MS = 86_400_000;
export type StepName = "day" | "week" | "month" | "quarter" | "year" | "step";

/** What each moment lasts, by how far apart the dates are. If they are uneven, just «step». */
export function stepName(dates: readonly unknown[]): StepName {
  const times = [...new Set(dates.map((date) => Date.parse(String(date))))].sort((a, b) => a - b);
  if (times.length < 2 || times.some(Number.isNaN)) return "step";
  const gaps = times.slice(1).map((time, i) => Math.round((time - (times[i] ?? 0)) / DAY_MS));
  const within = (from: number, to: number) => gaps.every((gap) => gap >= from && gap <= to);
  if (within(1, 1)) return "day";
  if (within(7, 7)) return "week";
  if (within(28, 31)) return "month";
  if (within(89, 92)) return "quarter";
  return within(365, 366) ? "year" : "step";
}
