/** What was chosen of a column, in the words a person would use (ADR 0392). */
import { type DatasetColumn, plainColumn } from "@mixto/core";
import { type FormatEnvironment, periodWriter, tolerantFormatter } from "@mixto/core/format";
import { addPeriods } from "@mixto/core/formula";
import { zoneClock } from "@mixto/core/zone-clock";
import { rangeEnds } from "./column-sketch";
import type { Look } from "./looking";
import { writerOf } from "./write-value";

export type LookSaid =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "range"; readonly from: string; readonly to: string }
  | { readonly kind: "either"; readonly one: string; readonly other: string }
  | { readonly kind: "many"; readonly count: number };

const text = (said: string): LookSaid => ({ kind: "text", text: said });

/** The day and the time of a date or a moment, as a clock of the zone says them. */
function wall(value: string, timeZone: string | undefined): { day: string; time: string } {
  if (!value.endsWith("Z")) return { day: value.slice(0, 10), time: value.slice(11, 19) };
  const { date, time } = zoneClock(timeZone ?? "UTC").point(Date.parse(value));
  return { day: date, time };
}

/** Whole days: by years or by months if they are whole, and if not, from one day to another. */
function daysText(first: string, after: string, environment: FormatEnvironment): string {
  const last = addPeriods(after, -1, "day") ?? after;
  const written = { locale: environment.locale, words: environment.words };
  const starts = (end: string) => first.endsWith(end) && after.endsWith(end);
  if (starts("-01-01")) return periodWriter(written, { year: "numeric" })(first, last);
  if (starts("-01")) {
    return periodWriter(written, { month: "short", year: "numeric" })(first, last);
  }
  return tolerantFormatter(environment).dateRange(first, last, true);
}

export function sayLook(
  { of, unit }: Look,
  column: DatasetColumn,
  environment: FormatEnvironment,
): LookSaid {
  const write = writerOf(column, environment);
  if (of.kind === "values") {
    const [one = "", other] = of.values;
    if (other === undefined) return text(write(one));
    return of.values.length === 2
      ? { kind: "either", one: write(one), other: write(other) }
      : { kind: "many", count: of.values.length };
  }
  const { from, to, type } = of;
  const between = (first: string, last: string): LookSaid =>
    first === last ? text(first) : { kind: "range", ...rangeEnds(first, last) };
  if (type === "time") return between(write(from), write(to ?? "24:00:00"));
  if (to === null) return text(write(from));
  if (type === "date" || type === "datetime") {
    const [start, end] = [
      wall(String(from), environment.timeZone),
      wall(String(to), environment.timeZone),
    ];
    if (unit !== "clock") return text(daysText(start.day, end.day, environment));
    const hour = writerOf(plainColumn("", "time"), environment);
    const day = (one: string) => tolerantFormatter(environment).dateRange(one, one, true);
    return between(
      `${day(start.day)} ${hour(start.time)}`,
      start.day === end.day ? hour(end.time) : `${day(end.day)} ${hour(end.time)}`,
    );
  }
  // Of whole numbers it is said up to which one: the next one is no longer in.
  return between(write(from), write(type === "integer" ? Number(to) - 1 : to));
}
