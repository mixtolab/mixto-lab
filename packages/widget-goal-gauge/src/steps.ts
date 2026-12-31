/**
 * The dates of a goal (ADR 0367): how far apart they are, those missing in between, and those still
 * to come until its month, its quarter or its year ends. They are calendar days, `YYYY-MM-DD`.
 */
import type { StepName } from "@mixto/widgets-kit/goal";

/** Until when the goal goes. `auto`: the end of what the dates start; `data`: the last of them. */
export const UNTIL = ["auto", "data", "week", "month", "quarter", "year"] as const;
export type Until = (typeof UNTIL)[number];

const DAY_MS = 86_400_000;
/** More columns than this say nothing, and a date far off by mistake would ask for thousands. */
export const MOST_STEPS = 800;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const numberOf = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
const dayOf = (number: number) => new Date(number * DAY_MS).toISOString().slice(0, 10);
const isDay = (key: unknown): key is string =>
  typeof key === "string" && DAY.test(key) && !Number.isNaN(numberOf(key));

/** The first day of the month that is `months` after that of this day. */
function monthAfter(day: string, months: number): string {
  const all = Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1 + months;
  const year = String(Math.floor(all / 12)).padStart(4, "0");
  return `${year}-${String((all % 12) + 1).padStart(2, "0")}-01`;
}

/** What each date lasts, also when some of them did not come; `null` with only one. */
export function stepOf(days: readonly string[]): Exclude<StepName, "step"> | null {
  if (days.length < 2) return null;
  const all = (of: (day: string) => boolean) => days.every(of);
  if (all((day) => day.endsWith("-01-01"))) return "year";
  const gaps = days.slice(1).map((day, at) => numberOf(day) - numberOf(days[at] ?? day));
  if (all((day) => day.endsWith("-01"))) {
    const quarters = all((day) => (Number(day.slice(5, 7)) - 1) % 3 === 0);
    return quarters ? "quarter" : "month";
  }
  return gaps.every((gap) => gap % 7 === 0) ? "week" : "day";
}

function nextOf(day: string, step: Exclude<StepName, "step">): string {
  if (step === "day") return dayOf(numberOf(day) + 1);
  if (step === "week") return dayOf(numberOf(day) + 7);
  return monthAfter(day, { month: 1, quarter: 3, year: 12 }[step]);
}

/** The last day of what a date starts. */
export const lastDayOf = (day: string, step: Exclude<StepName, "step">): string =>
  dayOf(numberOf(nextOf(day, step)) - 1);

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
const STARTED: Readonly<Record<Exclude<StepName, "step">, readonly Period[]>> = {
  day: ["month", "quarter", "year"],
  week: [],
  month: ["year"],
  quarter: ["year"],
  year: [],
};

export interface GoalDates {
  readonly step: Exclude<StepName, "step">;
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
  if (!keys.every(isDay)) return null;
  const known = [...keys].sort();
  if (new Set(known).size !== known.length) return null;
  const step = stepOf(known);
  const [first, last] = [known[0], known.at(-1)];
  if (step === null || first === undefined || last === undefined) return null;
  const ends = (): string | null => {
    if (until === "data") return null;
    if (until !== "auto") return periodOf(last, until, weekStart)[1];
    // Dates that start in the middle of a month do not say that the goal is of that month.
    for (const period of STARTED[step]) {
      const [start, after] = periodOf(first, period, weekStart);
      if (start === first && last < after) return after;
    }
    return null;
  };
  const after = ends();
  const days: string[] = [];
  for (let day = first; day <= last || (after !== null && day < after); day = nextOf(day, step)) {
    if (days.length === MOST_STEPS) return null;
    days.push(day);
  }
  // One of them is not where its step says: they are not even, and none can be left out.
  return known.every((day) => days.includes(day)) ? { step, days } : null;
}
