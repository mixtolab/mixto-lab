/**
 * Calendar dates for parameters: which day is today in the workspace's time zone, and the relative
 * ranges (today, yesterday, last N days, current week, month and year, and the previous period of
 * equal length) resolved to two concrete dates.
 *
 * A calendar date is an `YYYY-MM-DD` text, without time or zone. The time zone only counts to know
 * which day is today: from there everything is day arithmetic, so a time change does not shift any
 * range. The zone is not fixed here: it arrives with the context of each query.
 */
import { AppError, type DATE_PRESETS, type PAGE_RANGE_PRESETS, zoneClock } from "@mixto/core";

const DAY_MS = 86_400_000;
const DATE_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A date that exists, between years 0001 and 9999, in the form `YYYY-MM-DD`. */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = DATE_TEXT.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  return day <= daysInMonth(year, month);
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function utcDate(year: number, month: number, day: number): Date {
  const date = new Date(0);
  // `setUTCFullYear` does not read a year under 100 as of the twentieth century.
  date.setUTCFullYear(year, month - 1, day);
  return date;
}

/** Days from 1970-01-01 to the date. Negative before that date. */
export function dayNumber(date: string): number {
  if (!isCalendarDate(date)) {
    throw new AppError("internal", "A calendar date must be YYYY-MM-DD between 0001 and 9999");
  }
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return Math.round(utcDate(year, month, day).getTime() / DAY_MS);
}

/**
 * The date of a day number. A date outside years 0001 to 9999 cannot be written: it is an error of
 * whoever asks, not of the engine.
 */
export function fromDayNumber(days: number): string {
  const date = new Date(days * DAY_MS);
  const year = date.getUTCFullYear();
  if (!Number.isFinite(days) || Number.isNaN(year) || year < 1 || year > 9999) {
    throw new AppError("validation_failed", "The date falls outside the years 0001 to 9999", {
      details: { reason: "date_out_of_range" },
    });
  }
  const pad = (value: number, length = 2) => String(value).padStart(length, "0");
  return `${pad(year, 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function addDays(date: string, days: number): string {
  return fromDayNumber(dayNumber(date) + days);
}

/** Day of the week as in ISO 8601: 1 Monday ... 7 Sunday. */
export function isoWeekday(date: string): number {
  // 1970-01-01 was a Thursday (4).
  return ((((dayNumber(date) + 3) % 7) + 7) % 7) + 1;
}

/** Which day it is in a time zone at a given instant. */
export function calendarDateIn(timezone: string, instant: Date): string {
  return calendarDayIn(timezone)(instant);
}

/**
 * The same, to ask many times in the same zone: building the reader is what is expensive. It is used
 * by the shape engine, which looks at the day of each row (ADR 0160). It reads the zone with the
 * reader of `@mixto/core` (ADR 0187): a zone that does not exist is `invalid_timezone`, and an
 * instant outside years 0001 to 9999 in that zone, or one `Date` cannot count, `date_out_of_range`.
 */
export function calendarDayIn(timezone: string): (instant: Date) => string {
  const clock = zoneClock(timezone, { series: true });
  return (instant) => clock.dateAt(instant.getTime());
}

// ── Relative dates and ranges ──────────────────────────────────────────────────────────

/** Dates relative to today. The list is that of the declaration, in `@mixto/core`. */
export type DatePreset = (typeof DATE_PRESETS)[number];

/**
 * Ranges relative to today:
 * - `today`, `yesterday`: a single day.
 * - `last_days`: the last N days, today included.
 * - `this_week`, `this_month`, `this_year`: the current calendar period, whole.
 * - `week_to_date`, `month_to_date`, `year_to_date`: that same period up to today (ADR 0469).
 *
 * The list is that of the declaration, in `@mixto/core`.
 */
export type RangePreset = (typeof PAGE_RANGE_PRESETS)[number];

export interface DateRange {
  /** First day, included. */
  readonly from: string;
  /** Last day, included. */
  readonly to: string;
}

/** What is needed to resolve a relative date: which day is today and how it is counted. */
export interface CalendarContext {
  /** Today, in the workspace's time zone. */
  readonly today: string;
  /** First day of the week: 1 Monday ... 7 Sunday. */
  readonly weekStart: number;
}

export function resolveDatePreset(preset: DatePreset, calendar: CalendarContext): string {
  return preset === "today" ? calendar.today : addDays(calendar.today, -1);
}

export interface RangePresetRequest {
  readonly preset: RangePreset;
  /** Only with `last_days`: how many days, from 1 upwards. */
  readonly days: number | null;
  /** The previous period of equal length instead of the current one. */
  readonly previous: boolean;
}

/**
 * Resolves a relative range to two concrete dates.
 *
 * The equivalent previous period: for a day, the day before; for the last N days, the N days before
 * those; for a week, month or year, the previous calendar one, whole; and for one of those up to
 * today, the previous one up to the same day: of a shorter month, up to its last.
 */
export function resolveRangePreset(
  request: RangePresetRequest,
  calendar: CalendarContext,
): DateRange {
  const { today } = calendar;
  const shiftDays = (range: DateRange, days: number): DateRange => ({
    from: addDays(range.from, days),
    to: addDays(range.to, days),
  });
  switch (request.preset) {
    case "today":
    case "yesterday": {
      const day = resolveDatePreset(request.preset, calendar);
      return shiftDays({ from: day, to: day }, request.previous ? -1 : 0);
    }
    case "last_days": {
      const days = request.days;
      if (days === null || !Number.isSafeInteger(days) || days < 1) {
        throw new AppError("validation_failed", "A range of the last days needs how many days", {
          details: { reason: "invalid_days" },
        });
      }
      const range = { from: addDays(today, 1 - days), to: today };
      return shiftDays(range, request.previous ? -days : 0);
    }
    case "this_week": {
      const back = (isoWeekday(today) - calendar.weekStart + 7) % 7;
      const from = addDays(today, -back - (request.previous ? 7 : 0));
      return { from, to: addDays(from, 6) };
    }
    case "this_month": {
      let [year, month] = today.split("-").map(Number) as [number, number];
      if (request.previous) {
        month -= 1;
        if (month === 0) {
          month = 12;
          year -= 1;
        }
      }
      const first = monthStart(year, month);
      return { from: first, to: addDays(first, daysInMonth(year, month) - 1) };
    }
    case "this_year": {
      const year = Number(today.slice(0, 4)) - (request.previous ? 1 : 0);
      const from = monthStart(year, 1);
      return { from, to: addDays(monthStart(year, 12), 30) };
    }
    case "week_to_date": {
      const { from } = resolveRangePreset({ ...request, preset: "this_week" }, calendar);
      return { from, to: request.previous ? addDays(today, -7) : today };
    }
    case "month_to_date":
    case "year_to_date": {
      const whole = request.preset === "month_to_date" ? "this_month" : "this_year";
      const { from } = resolveRangePreset({ ...request, preset: whole }, calendar);
      if (!request.previous) return { from, to: today };
      const [, todayMonth, day] = today.split("-").map(Number) as [number, number, number];
      const [year, firstMonth] = from.split("-").map(Number) as [number, number];
      const month = whole === "this_month" ? firstMonth : todayMonth;
      const last = Math.min(day, daysInMonth(year, month));
      return { from, to: addDays(monthStart(year, month), last - 1) };
    }
  }
}

function monthStart(year: number, month: number): string {
  if (year < 1 || year > 9999) {
    throw new AppError("validation_failed", "The date falls outside the years 0001 to 9999", {
      details: { reason: "date_out_of_range" },
    });
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
}

/** How many days a range has, counting both ends. */
export function rangeLength(range: DateRange): number {
  return dayNumber(range.to) - dayNumber(range.from) + 1;
}
