/**
 * The dates of a goal (ADR 0367): how far apart they are, those missing in between, and those still
 * to come until its month, its quarter or its year ends. They are calendar days, `YYYY-MM-DD`.
 */
import {
  type DateStep,
  dayOf,
  evenDates,
  monthAfter,
  numberOf,
} from "@mixto/widgets-kit/date-steps";

export { lastDayOf, MOST_STEPS, stepOf } from "@mixto/widgets-kit/date-steps";

/** Until when the goal goes. `auto`: the end of what the dates start; `data`: the last of them. */
export const UNTIL = ["auto", "data", "week", "month", "quarter", "year"] as const;
export type Until = (typeof UNTIL)[number];

type Period = Exclude<Until, "auto" | "data">;
const MONTHS: Readonly<Record<Exclude<Period, "week">, number>> = {
  month: 1,
  quarter: 3,
  year: 12,
};

/** The first day of the period a day is in, and the first one after it. */
function periodOf(day: string, period: Period, weekStart: number): readonly [string, string] {
  if (period === "week") {
    // The first of January of 1970 was a Thursday.
    const number = numberOf(day);
    const start = number - ((((number + 4 - weekStart) % 7) + 7) % 7);
    return [dayOf(start), dayOf(start + 7)];
  }
  const months = MONTHS[period];
  const start = monthAfter(day, -((Number(day.slice(5, 7)) - 1) % months));
  return [start, monthAfter(start, months)];
}

/** What the dates may be the start of, from the shortest: a month of months is not a goal. */
const STARTED: Readonly<Record<DateStep, readonly Period[]>> = {
  day: ["month", "quarter", "year"],
  week: [],
  month: ["year"],
  quarter: ["year"],
  year: [],
};

export interface GoalDates {
  readonly step: DateStep;
  /** All of them, in order: those that came, those missing in between and those still to come. */
  readonly days: readonly string[];
}

/**
 * The dates of a goal, whole. `null` if they are not dates, if one repeats or if there is only one:
 * then nothing is known of how it is coming along.
 */
export function goalDates(
  keys: readonly unknown[],
  until: Until,
  weekStart: number,
): GoalDates | null {
  const endOf = (first: string, last: string, step: DateStep): string | null => {
    if (until === "data") return null;
    if (until !== "auto") return periodOf(last, until, weekStart)[1];
    // Dates that start in the middle of a month do not say that the goal is of that month.
    for (const period of STARTED[step]) {
      const [start, after] = periodOf(first, period, weekStart);
      if (start === first && last < after) return after;
    }
    return null;
  };
  let after: string | null | undefined;
  return evenDates(keys, (day, { first, last, step }) => {
    after ??= endOf(first, last, step);
    return after !== null && day < after;
  });
}
