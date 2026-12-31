/**
 * What is written of the calendar in one language: its names, the days of a month sheet and the
 * periods. It goes apart from the figures (`format.ts`), which every page writes: only whoever shows
 * a calendar downloads it.
 */
import { calendarDate, periodWriter, rangeWriter, type WrittenIn } from "./format";

type DateParts = Parameters<typeof periodWriter>[1];

/** Writes a day as the period it is on its own; what is not a day is returned as is. */
function dayWriter(writtenIn: WrittenIn, parts: DateParts): (day: string) => string {
  const write = periodWriter(writtenIn, parts);
  return (day) => (calendarDate(day) === null ? day : write(day, day));
}

/**
 * The names of the days, from Monday to Sunday, and of the months, from January to December, in one
 * language: to choose from a list which day the week starts on or which month opens the year.
 */
export function calendarNames(locale: string): {
  readonly weekdays: readonly string[];
  readonly months: readonly string[];
} {
  const weekday = dayWriter(locale, { weekday: "long" });
  const month = dayWriter(locale, { month: "long" });
  const two = (at: number) => String(at).padStart(2, "0");
  // 1 January 2024 was a Monday.
  return {
    weekdays: Array.from({ length: 7 }, (_, at) => weekday(`2024-01-${two(at + 1)}`)),
    months: Array.from({ length: 12 }, (_, at) => month(`2024-${two(at + 1)}-01`)),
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
 * The ways of writing a month sheet: in one language or, with an environment, with its words in that
 * of the screen (ADR 0372). The dates are calendar dates, without time:
 * they are written in UTC so that no zone shifts them to another day. A badly written language does
 * not bring the screen down: it is written with the machine's, which is what `Intl` does with a
 * language it does not know. What is not a day is returned as is.
 */
export function calendarWriter(writtenIn: WrittenIn): CalendarWriter {
  const make = (parts: DateParts) => dayWriter(writtenIn, parts);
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
    range: rangeWriter(writtenIn),
    months: (from, to) => {
      const [first, last] = [short(from), short(to)];
      // Joined by hand: for two months on their own some countries give the words of a whole date
      // («ene. a el oct.»).
      return first === last && year(from) === year(to) ? first : `${first}\u2009–\u2009${last}`;
    },
  };
}
