/**
 * The dates of a period comparison (F2 task 7, ADR 0162): which date each date is compared with,
 * and which range has to be requested from the source. The two alignment rules:
 *
 * - **Shift** (`shift`): so many days, weeks, months or years back.
 * - **Own calendar** (`calendar`): a dataset of the user says which date is compared with which.
 *
 * The product brings no fixed rule: whoever builds the page chooses it. Nothing is read here, the
 * clock is not looked at and there is no written time zone: everything arrives from the caller.
 *
 * A date may have nothing to be compared with (31 March against February, 29 February against a
 * year without it): then its pair is `null`. The "most similar" one is never taken, because the
 * same earlier date would be counted twice.
 */
import { AppError, type DocumentProblem, jsonPointer, MAX_DOCUMENT_PROBLEMS } from "@mixto/core";
import {
  addDays,
  type DateRange,
  dayNumber,
  fromDayNumber,
  isCalendarDate,
  rangeLength,
} from "./dates";

export type ShiftUnit = "day" | "week" | "month" | "year";

export interface ShiftRule {
  readonly kind: "shift";
  /** How many units back: an integer from 1 upwards. */
  readonly amount: number;
  readonly unit: ShiftUnit;
}

/** Cap of days of a range compared with an own calendar: a hundred years. */
export const CALENDAR_MAX_DAYS = 36_600;

// ── Months ──────────────────────────────────────────────────────────────────────────────

interface Month {
  readonly year: number;
  readonly month: number;
}

const pad = (value: number, length = 2): string => String(value).padStart(length, "0");

const dateText = ({ year, month }: Month, day: number): string =>
  `${pad(year, 4)}-${pad(month)}-${pad(day)}`;

const partsOf = (date: string): Month & { day: number } => ({
  year: Number(date.slice(0, 4)),
  month: Number(date.slice(5, 7)),
  day: Number(date.slice(8, 10)),
});

const outOfCalendar = (): AppError =>
  new AppError("validation_failed", "The date falls outside the years 0001 to 9999", {
    details: { reason: "date_out_of_range" },
  });

function monthsBack({ year, month }: Month, months: number): Month {
  const index = year * 12 + (month - 1) - months;
  const target = { year: Math.floor(index / 12), month: (((index % 12) + 12) % 12) + 1 };
  if (target.year < 1 || target.year > 9999) throw outOfCalendar();
  return target;
}

function lastDayOf(month: Month): number {
  // The length of the month is said by `isCalendarDate`: the leap year rule lives in a single
  // place.
  for (let day = 31; day > 28; day -= 1) {
    if (isCalendarDate(dateText(month, day))) return day;
  }
  return 28;
}

const isMonthStart = (date: string): boolean => date.endsWith("-01");

const isMonthEnd = (date: string): boolean => partsOf(date).day === lastDayOf(partsOf(date));

/** Whole months: from the first day of one month to the last of another (or of the same). */
export const isWholeMonths = (range: DateRange): boolean =>
  isMonthStart(range.from) && isMonthEnd(range.to);

// ── Shift ─────────────────────────────────────────────────────────────────────

function checkShift(rule: ShiftRule): void {
  if (!Number.isSafeInteger(rule.amount) || rule.amount < 1) {
    throw new AppError("validation_failed", "A shift needs a positive whole amount", {
      details: { reason: "invalid_shift" },
    });
  }
}

const monthsOf = (rule: ShiftRule): number => rule.amount * (rule.unit === "year" ? 12 : 1);

const daysOf = (rule: ShiftRule): number => rule.amount * (rule.unit === "week" ? 7 : 1);

/**
 * The date `date` is compared with, or `null` if it does not exist. In days and weeks it is day
 * arithmetic. In months and years it is the same day number, and `null` if that month does not have
 * it.
 */
export function shiftDate(date: string, rule: ShiftRule): string | null {
  checkShift(rule);
  if (rule.unit === "day" || rule.unit === "week") return addDays(date, -daysOf(rule));
  const { day } = partsOf(date);
  const target = monthsBack(partsOf(date), monthsOf(rule));
  return day <= lastDayOf(target) ? dateText(target, day) : null;
}

/**
 * The range requested from the source to compare `range`. Every pair `shiftDate` gives for a date of
 * `range` falls inside it. `null` if no date of the range has a pair.
 *
 * With months and years, an end that does not exist is moved toward the inside of the range (the
 * start to the next month, the end to the last day of the month). If the range is whole months, it
 * is compared against whole months: all of February against all of January, although January has
 * three more days. Those days have no current date and stay in the comparison total, not in the
 * series.
 */
export function shiftRange(range: DateRange, rule: ShiftRule): DateRange | null {
  checkShift(rule);
  if (rangeLength(range) < 1) return null;
  if (rule.unit === "day" || rule.unit === "week") {
    const days = daysOf(rule);
    return { from: addDays(range.from, -days), to: addDays(range.to, -days) };
  }
  const months = monthsOf(rule);
  const first = monthsBack(partsOf(range.from), months);
  const last = monthsBack(partsOf(range.to), months);
  if (isWholeMonths(range)) {
    return { from: dateText(first, 1), to: dateText(last, lastDayOf(last)) };
  }
  const from =
    partsOf(range.from).day <= lastDayOf(first)
      ? dateText(first, partsOf(range.from).day)
      : addDays(dateText(first, lastDayOf(first)), 1);
  const to = dateText(last, Math.min(partsOf(range.to).day, lastDayOf(last)));
  return from <= to ? { from, to } : null;
}

/**
 * The period before the range, as a shift rule. Whole months go back as many months as the range
 * has (the previous month, the previous quarter, the previous year); any other range goes back as
 * many days as it lasts.
 */
export function previousPeriodRule(range: DateRange): ShiftRule {
  if (isWholeMonths(range)) {
    const from = partsOf(range.from);
    const to = partsOf(range.to);
    const amount = to.year * 12 + to.month - (from.year * 12 + from.month) + 1;
    return { kind: "shift", amount, unit: "month" };
  }
  return { kind: "shift", amount: rangeLength(range), unit: "day" };
}

/**
 * How many whole weeks back is closest to a shift, measured on the first date of the range that has
 * a pair. A year is 52 weeks and one or two days; a month, 4 and up to three.
 * `null` if the shift is of less than half a week (the closest
 * would be the same week) or if no date of the range has a pair.
 */
export function wholeWeeksOf(range: DateRange, rule: ShiftRule): number | null {
  if (rule.unit === "week") return rule.amount;
  // Four days are enough: in months and years, only 29 to 31 can be without a pair.
  for (let offset = 0; offset < Math.min(rangeLength(range), 4); offset += 1) {
    const date = addDays(range.from, offset);
    const pair = shiftDate(date, rule);
    if (pair === null) continue;
    const weeks = Math.round((dayNumber(date) - dayNumber(pair)) / 7);
    return weeks === 0 ? null : weeks;
  }
  return null;
}

/**
 * A source labels each weekly bucket with its first date, whatever weekday it uses. Keep that
 * weekday across year boundaries (including week 53). At either edge both buckets must cover
 * exactly the same offsets from their respective starts.
 */
export function weeklyAlignment(
  current: DateRange,
  rule: ShiftRule,
  until: string,
  fetch: DateRange | null,
): (label: string) => string | null {
  const weeks = wholeWeeksOf(current, rule);
  if (weeks === null || fetch === null) return () => null;
  const back = weeks * 7;
  const from = dayNumber(current.from);
  const to = dayNumber(until);
  const otherFrom = dayNumber(fetch.from);
  const otherTo = dayNumber(fetch.to);
  return (label) => {
    const start = dayNumber(label);
    const target = start - back;
    if (
      start > to ||
      start + 6 < from ||
      Math.max(0, from - start) !== Math.max(0, otherFrom - target) ||
      Math.min(6, to - start) !== Math.min(6, otherTo - target)
    )
      return null;
    return fromDayNumber(target);
  };
}

// ── Own calendar ──────────────────────────────────────────────────────────────────

export type CalendarProblemReason =
  /** A value that is not an `YYYY-MM-DD` date. */
  | "invalid_date"
  /** A row without the current date, or without the date it is compared with. */
  | "missing_value"
  /** A repeated current date, or two dates of the range against the same earlier date. */
  | "duplicate_date"
  /** A date of the requested range that the calendar does not bring. */
  | "missing_date"
  /** The pair is not earlier than its date, or is more than `CALENDAR_MAX_DAYS` days away. */
  | "out_of_range"
  | "too_many_problems";

export type CalendarProblem = DocumentProblem<CalendarProblemReason>;

/** A row of the calendar: the date and the date it is compared with, as they arrived. */
export interface CalendarRow {
  readonly date: unknown;
  readonly compareTo: unknown;
}

/** The names of the two columns, so that a problem's path says which it is. */
export interface CalendarColumns {
  readonly date: string;
  readonly compareTo: string;
}

export interface CalendarAlignment {
  /** Each date of the range → the date it is compared with. */
  readonly pairs: ReadonlyMap<string, string>;
  /** From the oldest to the newest of the comparison dates: what is requested from the source. */
  readonly range: DateRange;
  /**
   * The comparison dates fill `range` without gaps. If not, the comparison total is only correct
   * filtering the result to these dates.
   */
  readonly contiguous: boolean;
}

export type CalendarCheck =
  | { readonly ok: true; readonly alignment: CalendarAlignment }
  | { readonly ok: false; readonly problems: readonly CalendarProblem[] };

/**
 * Checks an own calendar for a range. Each problem carries its path: `/rows/<row>/<column>`, or
 * `/dates/<date>` for a missing date. With a single problem there is no alignment: a half-aligned
 * result never comes out.
 *
 * Repeated current dates and values that are not dates are looked at over the whole calendar. That
 * a pair is well placed and not repeated, only on the dates of the range: the rest is not used.
 */
export function checkCalendar(
  rows: readonly CalendarRow[],
  range: DateRange,
  columns: CalendarColumns,
): CalendarCheck {
  const length = rangeLength(range);
  if (length < 1 || length > CALENDAR_MAX_DAYS) {
    throw new AppError("validation_failed", "The range cannot be compared with a calendar", {
      details: { reason: "calendar_range_too_long", max: CALENDAR_MAX_DAYS },
    });
  }
  const problems: CalendarProblem[] = [];
  let more = false;
  const report = (
    path: PropertyKey[],
    reason: CalendarProblemReason,
    params: CalendarProblem["params"] = {},
  ) => {
    if (problems.length < MAX_DOCUMENT_PROBLEMS - 1) {
      problems.push({ path: jsonPointer(path), reason, params });
    } else more = true;
  };

  const seen = new Map<string, number>();
  const used = new Map<string, number>();
  const pairs = new Map<string, string>();
  for (const [index, row] of rows.entries()) {
    const read = (value: unknown, column: string): string | null => {
      if (value === null || value === undefined) {
        report(["rows", index, column], "missing_value");
        return null;
      }
      if (!isCalendarDate(value)) {
        report(["rows", index, column], "invalid_date");
        return null;
      }
      return value;
    };
    const date = read(row.date, columns.date);
    const compareTo = read(row.compareTo, columns.compareTo);
    if (date === null) continue;
    const first = seen.get(date);
    if (first !== undefined) {
      report(["rows", index, columns.date], "duplicate_date", { date, firstRow: first });
      continue;
    }
    seen.set(date, index);
    if (compareTo === null || date < range.from || date > range.to) continue;
    const back = dayNumber(date) - dayNumber(compareTo);
    if (back < 1 || back > CALENDAR_MAX_DAYS) {
      report(["rows", index, columns.compareTo], "out_of_range", {
        date,
        compareTo,
        maximumDays: CALENDAR_MAX_DAYS,
      });
      continue;
    }
    const taken = used.get(compareTo);
    if (taken !== undefined) {
      report(["rows", index, columns.compareTo], "duplicate_date", {
        date: compareTo,
        firstRow: taken,
      });
      continue;
    }
    used.set(compareTo, index);
    pairs.set(date, compareTo);
  }

  const start = dayNumber(range.from);
  for (let offset = 0; offset < length; offset += 1) {
    const date = fromDayNumber(start + offset);
    if (!seen.has(date)) report(["dates", date], "missing_date", { date });
    // With the list full there is no need to keep counting.
    if (more) break;
  }

  if (more) problems.push({ path: "", reason: "too_many_problems", params: {} });
  if (problems.length > 0) return { ok: false, problems };

  // Without problems, each date of the range has its pair: there is at least one.
  let from = "9999-12-31";
  let to = "0001-01-01";
  for (const compareTo of pairs.values()) {
    if (compareTo < from) from = compareTo;
    if (compareTo > to) to = compareTo;
  }
  const compared = { from, to };
  return {
    ok: true,
    alignment: { pairs, range: compared, contiguous: rangeLength(compared) === pairs.size },
  };
}
