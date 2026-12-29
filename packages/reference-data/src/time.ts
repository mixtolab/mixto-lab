/**
 * Dates and instants with integers. A civil date is the number of days since 1970-01-01 and an
 * instant, the minutes since that same start in UTC.
 *
 * The local time and its changes come from a rule delivered as configuration (`ClockRule`), not
 * from the machine's time zone database: that database changes with the Node version, and with it
 * the data of the same seed would change. The product fixes no zone.
 */

export const MINUTES_PER_DAY = 1440;

/** The day number of a civil date (Gregorian calendar). */
export function dayNumber(year: number, month: number, day: number): number {
  return Math.round(Date.UTC(year, month - 1, day) / 86_400_000);
}

export interface CivilDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export function civilDate(day: number): CivilDate {
  const date = new Date(day * 86_400_000);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

const two = (value: number): string => String(value).padStart(2, "0");

export function formatDate(day: number): string {
  const { year, month, day: dayOfMonth } = civilDate(day);
  return `${year}-${two(month)}-${two(dayOfMonth)}`;
}

/** Reads `YYYY-MM-DD`. It rejects a date that does not exist, like 30 February. */
export function parseDate(text: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (match) {
    const day = dayNumber(Number(match[1]), Number(match[2]), Number(match[3]));
    if (formatDate(day) === text) return day;
  }
  throw new Error(`Fecha no válida: "${text}" (se espera AAAA-MM-DD)`);
}

export function formatInstant(minutes: number): string {
  const day = Math.floor(minutes / MINUTES_PER_DAY);
  const rest = minutes - day * MINUTES_PER_DAY;
  return `${formatDate(day)}T${two(Math.floor(rest / 60))}:${two(rest % 60)}:00Z`;
}

/** Reads an instant `YYYY-MM-DDTHH:MM:00Z`, with minute precision. */
export function parseInstant(text: string): number {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):00Z$/.exec(text);
  if (match) {
    const hour = Number(match[2]);
    const minute = Number(match[3]);
    if (hour < 24 && minute < 60) {
      return parseDate(match[1] ?? "") * MINUTES_PER_DAY + hour * 60 + minute;
    }
  }
  throw new Error(`Instante no válido: "${text}" (se espera AAAA-MM-DDTHH:MM:00Z)`);
}

/** 0 is Monday and 6, Sunday. 1970-01-01 was a Thursday. */
export function weekday(day: number): number {
  return (((day + 3) % 7) + 7) % 7;
}

export function lastDayOfMonth(year: number, month: number): number {
  return dayNumber(month === 12 ? year + 1 : year, month === 12 ? 1 : month + 1, 1) - 1;
}

/** The day number of the `n`-th `dayOfWeek` of the month. With `n` = -1, the last. */
export function nthWeekday(year: number, month: number, dayOfWeek: number, n: number): number {
  if (n === -1) {
    const last = lastDayOfMonth(year, month);
    return last - ((weekday(last) - dayOfWeek + 7) % 7);
  }
  const first = dayNumber(year, month, 1);
  return first + ((dayOfWeek - weekday(first) + 7) % 7) + (n - 1) * 7;
}

/**
 * The moment of the year in which the clock changes, written in the local time from before the
 * change.
 */
export interface ClockChange {
  readonly month: number;
  /** The first (1) to fourth (4) of that day of the week in the month, or the last (-1). */
  readonly week: 1 | 2 | 3 | 4 | -1;
  /** 0 is Monday and 6, Sunday. */
  readonly weekday: number;
  /** From 1 to 4: that way the local date never goes back or skips a whole day. */
  readonly hour: number;
}

export interface ClockRule {
  /** Minutes added to UTC to get the local time, outside summer time. */
  readonly offsetMinutes: number;
  readonly daylight?: {
    readonly offsetMinutes: number;
    readonly starts: ClockChange;
    readonly ends: ClockChange;
  };
}

export interface Clock {
  /** The offset in force at an instant, in minutes. */
  offsetAt(instant: number): number;
  /** The instant at which a local date starts. */
  dayStart(day: number): number;
  /** The local date and hour of an instant. */
  local(instant: number): { readonly day: number; readonly hour: number };
}

export function createClock(rule: ClockRule): Clock {
  const daylight = rule.daylight;
  const changeAt = (year: number, change: ClockChange, offsetBefore: number): number =>
    nthWeekday(year, change.month, change.weekday, change.week) * MINUTES_PER_DAY +
    change.hour * 60 -
    offsetBefore;

  const offsetAt = (instant: number): number => {
    if (!daylight) return rule.offsetMinutes;
    const { year } = civilDate(Math.floor((instant + rule.offsetMinutes) / MINUTES_PER_DAY));
    const starts = changeAt(year, daylight.starts, rule.offsetMinutes);
    const ends = changeAt(year, daylight.ends, daylight.offsetMinutes);
    const inside =
      starts < ends ? instant >= starts && instant < ends : instant >= starts || instant < ends;
    return inside ? daylight.offsetMinutes : rule.offsetMinutes;
  };

  const local = (instant: number): { day: number; hour: number } => {
    const minutes = instant + offsetAt(instant);
    const day = Math.floor(minutes / MINUTES_PER_DAY);
    return { day, hour: Math.floor((minutes - day * MINUTES_PER_DAY) / 60) };
  };

  const dayStart = (day: number): number => {
    // Changes go between 1 and 4: at local midnight a single offset rules.
    const candidate = day * MINUTES_PER_DAY - rule.offsetMinutes;
    return day * MINUTES_PER_DAY - offsetAt(candidate - 60);
  };

  return { offsetAt, local, dayStart };
}
