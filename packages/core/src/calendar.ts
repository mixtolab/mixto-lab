/**
 * What is written of the calendar in one language: its names, the days of a month sheet and the
 * periods. It goes apart from the figures (`format.ts`), which every page writes: only whoever shows
 * a calendar downloads it.
 */
import { calendarDate, rangeWriter } from "./format";

/**
 * The names of the days, from Monday to Sunday, and of the months, from January to December, in one
 * language: to choose from a list which day the week starts on or which month opens the year.
 */
export function calendarNames(locale: string): {
  readonly weekdays: readonly string[];
  readonly months: readonly string[];
} {
  const options = { calendar: "gregory", timeZone: "UTC" } as const;
  const weekday = new Intl.DateTimeFormat(locale, { ...options, weekday: "long" });
  const month = new Intl.DateTimeFormat(locale, { ...options, month: "long" });
  // 1 January 2024 was a Monday.
  return {
    weekdays: Array.from({ length: 7 }, (_, at) => weekday.format(Date.UTC(2024, 0, 1 + at))),
    months: Array.from({ length: 12 }, (_, at) => month.format(Date.UTC(2024, at, 1))),
  };
}

/** What a month sheet writes (ADR 0292). Each day goes as `YYYY-MM-DD`, without a zone. */
export interface CalendarWriter {
  /** The month and year of the day: «septiembre de 2026». */
  month(day: string): string;
  /** The weekday in one or two letters, for the header of the sheet. */
  weekdayShort(day: string): string;
  /** The whole weekday, for whoever reads the header with a screen reader. */
  weekdayLong(day: string): string;
  /** The number of the day in the month, with the language's numerals. */
  dayNumber(day: string): string;
  /** The whole date, with the weekday: what a screen reader says on each day. */
  full(day: string): string;
  /** The date as it reads in a field: «14 dic 2026». */
  date(day: string): string;
  /** The year of the day: «2026». */
  year(day: string): string;
  /** A short period, with or without year: «14–20 dic». With a single day, that day. */
  range(from: string, to: string, withYear: boolean): string;
  /** The months from one day to another, without year: «ene–mar». In a single month, that one. */
  months(from: string, to: string): string;
}

/**
 * The ways of writing a month sheet in one language. The dates are calendar dates, without time:
 * they are written in UTC so that no zone shifts them to another day. A badly written language does
 * not bring the screen down: it is written with the machine's, which is what `Intl` does with a
 * language it does not know. What is not a day is returned as is.
 */
export function calendarWriter(locale: string): CalendarWriter {
  const make = (options: Intl.DateTimeFormatOptions): ((day: string) => string) => {
    const all = { ...options, calendar: "gregory", timeZone: "UTC" } as const;
    let format: Intl.DateTimeFormat;
    try {
      format = new Intl.DateTimeFormat(locale, all);
    } catch {
      format = new Intl.DateTimeFormat(undefined, all);
    }
    return (day) => {
      const date = calendarDate(day);
      return date === null ? day : format.format(date);
    };
  };
  const short = make({ month: "short" });
  const year = make({ year: "numeric" });
  return {
    month: make({ month: "long", year: "numeric" }),
    weekdayShort: make({ weekday: "narrow" }),
    weekdayLong: make({ weekday: "long" }),
    dayNumber: make({ day: "numeric" }),
    full: make({ dateStyle: "full" }),
    date: make({ dateStyle: "medium" }),
    year,
    range: rangeWriter(locale),
    months: (from, to) => {
      const [first, last] = [short(from), short(to)];
      // Joined by hand: for two months on their own some countries give the words of a whole date
      // («ene. a el oct.»).
      return first === last && year(from) === year(to) ? first : `${first}\u2009–\u2009${last}`;
    },
  };
}
