/**
 * The calculations of a calendar over days without time (`yyyy-mm-dd`): there is no time zone to
 * apply, because a calendar day is the same in all of them (ADR 0187). Everything is counted and
 * read in UTC; never in the browser's zone.
 */

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

/** Like `Date.UTC`, which would read a year under 100 as one of the twentieth century. */
function utcTime(year: number, month: number, date: number): number {
  return new Date(0).setUTCFullYear(year, month, date);
}

/** The day number since 1-1-1970, or `null` if the text is not a day that exists. */
export function dayNumber(day: string): number | null {
  const match = DAY.exec(day);
  if (!match) return null;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const time = utcTime(year, month - 1, date);
  const back = new Date(time);
  // 31 February does not exist: it would move to March.
  if (back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1) return null;
  if (back.getUTCDate() !== date) return null;
  return time / MS_PER_DAY;
}

/** The day of a number, as `yyyy-mm-dd`. */
export function dayText(number: number): string {
  return new Date(number * MS_PER_DAY).toISOString().slice(0, 10);
}

export function isDay(value: string): boolean {
  return dayNumber(value) !== null;
}

/** `day` plus `count` days. */
export function addDays(day: string, count: number): string {
  const number = dayNumber(day);
  return number === null ? day : dayText(number + count);
}

/** The same day `count` months later; if that month is shorter, its last day. */
export function addMonths(day: string, count: number): string {
  const number = dayNumber(day);
  if (number === null) return day;
  const date = new Date(number * MS_PER_DAY);
  const target = utcTime(date.getUTCFullYear(), date.getUTCMonth() + count, 1);
  const first = new Date(target);
  const last = new Date(utcTime(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return dayText(
    utcTime(first.getUTCFullYear(), first.getUTCMonth(), Math.min(date.getUTCDate(), last)) /
      MS_PER_DAY,
  );
}

/** The first day of the month of `day`. */
export function monthStart(day: string): string {
  return `${day.slice(0, 7)}-01`;
}

/**
 * The day of the week from 1 (Monday) to 7 (Sunday), the same count as `weekStart` in the workspace
 * settings.
 */
export function weekday(day: string): number {
  const number = dayNumber(day) ?? 0;
  // 1-1-1970 was a Thursday (4).
  return ((((number + 3) % 7) + 7) % 7) + 1;
}

/** The first day of the week of `day`, with the week that starts on `weekStart` (1 to 7). */
export function weekStartOf(day: string, weekStart: number): string {
  const back = (weekday(day) - weekStart + 7) % 7;
  return addDays(day, -back);
}

/**
 * The number of the week of `day` within its year, with the week that starts on `weekStart`. The
 * week belongs to the year where most of its days fall, and week 1 is the first one like that. With
 * the week starting on Monday it is that of ISO 8601.
 */
export function weekNumber(day: string, weekStart: number): number {
  // The fourth day of the week says which year it belongs to: four of its seven days fall with it.
  const middle = addDays(weekStartOf(day, weekStart), 3);
  const first = dayNumber(`${middle.slice(0, 4)}-01-01`) ?? 0;
  return Math.floor(((dayNumber(middle) ?? 0) - first) / 7) + 1;
}

/**
 * The days a month sheet shows: whole weeks, from the one containing day 1 to the one containing
 * the last. There are 4, 5 or 6 weeks, depending on the month and the day the week starts.
 */
export function monthWeeks(month: string, weekStart: number): string[][] {
  const first = monthStart(month);
  const nextMonth = addMonths(first, 1);
  const weeks: string[][] = [];
  let cursor = weekStartOf(first, weekStart);
  while (cursor < nextMonth) {
    const week = Array.from({ length: 7 }, (_, index) => addDays(cursor, index));
    weeks.push(week);
    cursor = addDays(cursor, 7);
  }
  return weeks;
}

/** `day` within `[min, max]`; an empty end sets no limit. */
export function clampDay(day: string, min?: string, max?: string): string {
  if (min && isDay(min) && day < min) return min;
  if (max && isDay(max) && day > max) return max;
  return day;
}

/** Whether `day` is between the two ends, inclusive. An empty end sets no limit. */
export function withinDays(day: string, min?: string, max?: string): boolean {
  return !((min && isDay(min) && day < min) || (max && isDay(max) && day > max));
}
