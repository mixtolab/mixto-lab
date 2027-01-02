/** How a period is said in a few words, beside the figure of it (ADR 0422). */
import { type CalendarWriter, calendarWriter } from "@mixto/core/calendar";
import type { WrittenIn } from "@mixto/core/format";

export interface PeriodText {
  readonly text: string;
  /** Without its year, for where it is not needed; of whole years, the same. */
  readonly bare: string;
  /** It is a year or some months, whole: «in 2025», and not «from the 3rd to the 9th». */
  readonly whole: boolean;
}

const DAY_MS = 86_400_000;
const endsMonth = (day: string) =>
  new Date(Date.parse(day) + DAY_MS).toISOString().slice(8, 10) === "01";

/** Some months by their names, without the dot that some languages cut them with. */
export const monthsText = (calendar: CalendarWriter, from: string, to: string): string =>
  calendar.months(from, to).replace(/(\p{L})\.(?=$|[\s–-])/gu, "$1");

/**
 * The dates of a period as short as they can be said: a whole year by its number and whole months by
 * their names; the rest, from day to day. Always with its year: on its own, nothing else says it.
 */
export function periodText(
  { from, to }: { readonly from: string; readonly to: string },
  writtenIn: Exclude<WrittenIn, string>,
): PeriodText {
  const calendar = calendarWriter(writtenIn);
  if (Number.isNaN(Date.parse(to)) || from.slice(8) !== "01" || !endsMonth(to)) {
    return {
      text: calendar.range(from, to, true),
      bare: calendar.range(from, to, false),
      whole: false,
    };
  }
  const [first, last] = [calendar.year(from), calendar.year(to)];
  if (from.slice(5, 7) === "01" && to.slice(5, 7) === "12") {
    const years = first === last ? first : `${first}–${last}`;
    return { text: years, bare: years, whole: true };
  }
  if (first === last) {
    const months = monthsText(calendar, from, to);
    return { text: `${months} ${first}`, bare: months, whole: true };
  }
  const [start, end] = [from, to].map((day) => monthsText(calendar, day, day));
  const both = `${start} ${first} – ${end} ${last}`;
  return { text: both, bare: both, whole: true };
}
