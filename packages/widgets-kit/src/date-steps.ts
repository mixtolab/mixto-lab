/**
 * Dates one after another (ADR 0367 and 0376): what each one lasts, and all those there are from the
 * first to the last, also when some of them did not come. They are calendar days, `YYYY-MM-DD`.
 */
import type { StepName } from "./goal";

/** What a date lasts, when they are even. */
export type DateStep = Exclude<StepName, "step">;

const DAY_MS = 86_400_000;
/** More columns than this say nothing, and a date far off by mistake would ask for thousands. */
export const MOST_STEPS = 800;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const numberOf = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
export const dayOf = (number: number) => new Date(number * DAY_MS).toISOString().slice(0, 10);
export const isDay = (key: unknown): key is string =>
  typeof key === "string" && DAY.test(key) && !Number.isNaN(numberOf(key));

/** The first day of the month that is `months` after that of this day. */
export function monthAfter(day: string, months: number): string {
  const all = Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1 + months;
  const year = String(Math.floor(all / 12)).padStart(4, "0");
  return `${year}-${String((all % 12) + 1).padStart(2, "0")}-01`;
}

/** What each date lasts, also when some of them did not come; `null` with only one. */
export function stepOf(days: readonly string[]): DateStep | null {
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

export function nextOf(day: string, step: DateStep): string {
  if (step === "day") return dayOf(numberOf(day) + 1);
  if (step === "week") return dayOf(numberOf(day) + 7);
  return monthAfter(day, { month: 1, quarter: 3, year: 12 }[step]);
}

/** The last day of what a date starts. */
export const lastDayOf = (day: string, step: DateStep): string =>
  dayOf(numberOf(nextOf(day, step)) - 1);

/**
 * Every date from the first one to the last, and on while `goesOn` says so. `null` if they are not
 * dates, if one repeats, if there is only one or if they are not even.
 */
export function evenDates(
  keys: readonly unknown[],
  goesOn: (day: string, known: { first: string; last: string; step: DateStep }) => boolean = () =>
    false,
): { readonly step: DateStep; readonly days: readonly string[] } | null {
  if (!keys.every(isDay)) return null;
  const known = [...keys].sort();
  if (new Set(known).size !== known.length) return null;
  const step = stepOf(known);
  const [first, last] = [known[0], known.at(-1)];
  if (step === null || first === undefined || last === undefined) return null;
  const days: string[] = [];
  for (
    let day = first;
    day <= last || goesOn(day, { first, last, step });
    day = nextOf(day, step)
  ) {
    if (days.length === MOST_STEPS) return null;
    days.push(day);
  }
  // One of them is not where its step says: they are not even, and none can be left out.
  return known.every((day) => days.includes(day)) ? { step, days } : null;
}
