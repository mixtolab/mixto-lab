/**
 * The dates of a formula: text `YYYY-MM-DD`, without time or zone. An instant or a clock time is
 * turned into its day first, with the configured zone. From there on it is all day arithmetic.
 */
import { AppError, isAppError } from "../errors";
import type { ZoneClock } from "../zone-clock";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export interface CalendarDay {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export function partsOf(date: string): CalendarDay {
  return {
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8, 10)),
  };
}

const daysInMonth = (year: number, month: number): number =>
  month === 2
    ? year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
      ? 29
      : 28
    : [4, 6, 9, 11].includes(month)
      ? 30
      : 31;

const pad = (value: number, length: number) => String(value).padStart(length, "0");

/**
 * The date, or `null` if it does not exist (30 February) or falls outside the years 0001 to 9999.
 */
export function dateOf(year: number, month: number, day: number): string | null {
  if (![year, month, day].every(Number.isInteger)) return null;
  if (year < 1 || year > 9999 || month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

/** Days since 1970-01-01. */
export function dayNumberOf(date: string): number {
  const { year, month, day } = partsOf(date);
  const utc = new Date(0);
  // `Date.UTC` would read a year under 100 as one of the twentieth century.
  utc.setUTCFullYear(year, month - 1, day);
  return Math.round(utc.getTime() / DAY_MS);
}

function dateOfNumber(days: number): string | null {
  const utc = new Date(days * DAY_MS);
  return Number.isNaN(utc.getTime())
    ? null
    : dateOf(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate());
}

export const FORMULA_PERIODS = ["day", "week", "month", "quarter", "year"] as const;
export type FormulaPeriod = (typeof FORMULA_PERIODS)[number];

/** How many days since the first of the week: 0 to 6. `firstDay`: 1 Monday … 7 Sunday. */
export function daysIntoWeek(date: string, firstDay: number): number {
  // 1970-01-01 was a Thursday (4).
  return (((dayNumberOf(date) + 4 - firstDay) % 7) + 7) % 7;
}

export function periodStart(date: string, period: FormulaPeriod, firstDay: number): string | null {
  const { year, month } = partsOf(date);
  switch (period) {
    case "day":
      return date;
    case "week":
      return dateOfNumber(dayNumberOf(date) - daysIntoWeek(date, firstDay));
    case "month":
      return dateOf(year, month, 1);
    case "quarter":
      return dateOf(year, month - ((month - 1) % 3), 1);
    case "year":
      return dateOf(year, 1, 1);
  }
}

const MONTHS: Readonly<Partial<Record<FormulaPeriod, number>>> = { month: 1, quarter: 3, year: 12 };

/** Adds periods. A 31 January plus one month is the last day of February. */
export function addPeriods(date: string, count: number, period: FormulaPeriod): string | null {
  const months = MONTHS[period];
  if (months === undefined) {
    return dateOfNumber(dayNumberOf(date) + count * (period === "week" ? 7 : 1));
  }
  const { year, month, day } = partsOf(date);
  const total = year * 12 + (month - 1) + count * months;
  const [newYear, newMonth] = [Math.floor(total / 12), (((total % 12) + 12) % 12) + 1];
  if (newYear < 1 || newYear > 9999) return null;
  return dateOf(newYear, newMonth, Math.min(day, daysInMonth(newYear, newMonth)));
}

/**
 * How many period starts there are between the two dates: from 31 January to 1 February there is
 * one month. Negative if the second comes before.
 */
export function periodsBetween(
  from: string,
  to: string,
  period: FormulaPeriod,
  firstDay: number,
): number {
  if (period === "day") return dayNumberOf(to) - dayNumberOf(from);
  if (period === "week") {
    const start = (date: string) => dayNumberOf(date) - daysIntoWeek(date, firstDay);
    return (start(to) - start(from)) / 7;
  }
  const months = MONTHS[period] ?? 1;
  const index = (date: string) => {
    const { year, month } = partsOf(date);
    return Math.floor((year * 12 + month - 1) / months);
  };
  return index(to) - index(from);
}

/**
 * The day and time of a `datetime`: with `Z` it is an instant and is read in the zone; without it,
 * not. `null` if in that zone it falls outside the years 0001 to 9999: `9999-12-31T23:59:59Z` is
 * usually "no end".
 */
export function clockReading(
  value: string,
  zone: ZoneClock,
): { date: string; hour: number } | null {
  if (!value.endsWith("Z")) return { date: value.slice(0, 10), hour: Number(value.slice(11, 13)) };
  const instant = Date.parse(value);
  if (Number.isNaN(instant)) throw new AppError("internal", "A datetime value is not valid");
  try {
    const { wall } = zone.at(instant);
    const day = Math.floor(wall / DAY_MS);
    const date = dateOfNumber(day);
    return date === null ? null : { date, hour: Math.floor((wall - day * DAY_MS) / HOUR_MS) };
  } catch (error) {
    if (isAppError(error) && error.details?.reason === "date_out_of_range") return null;
    throw error;
  }
}
