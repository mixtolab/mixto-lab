/**
 * Where each point of a time series falls, to pair it with the period it is compared with (ADR
 * 0162). The clock of the workspace's zone is compared, not how many hours passed: 09:00 of one day
 * against 09:00 of the other, even if the time changed in between.
 *
 * - A date (`YYYY-MM-DD`) is itself.
 * - A `datetime` without zone is a clock time and is read as is.
 * - An instant (with `Z`) is read in the workspace's zone, which arrives from the caller.
 *
 * The time that repeats when the clock is set back is two points: the first pass is compared with
 * the first and the second with the second. The time that does not exist when setting it forward
 * has no pair.
 */
import { type ZoneClock, zoneClock } from "@mixto/core";
import { isCalendarDate } from "./dates";

export interface TimePoint {
  readonly date: string;
  /** The clock time, without extra zeros in the fraction; empty in a bare date. */
  readonly time: string;
  /** 0 the first time the clock shows that time that day; 1 the second. */
  readonly turn: 0 | 1;
  /** It is the first instant of its day (midnight, or 01:00 if that day midnight does not exist). */
  readonly dayStart: boolean;
}

const DATETIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z)?$/;

/**
 * Reads time points in a zone. Building the zone reader is what is expensive: it is built once, and
 * only if an instant arrives. Returns `null` if the text is not a date or a `datetime`.
 *
 * The zone is read by the reader of `@mixto/core` (ADR 0187), in its form for series: a long series
 * asks for thousands of instants, and the offset is asked of `Intl` at the edges of each hour and
 * not for each instant. An instant outside years 0001 to 9999 in the zone is `date_out_of_range`;
 * those at the edges of those years are read, although the day before or after no longer has a
 * date.
 */
export function timeReader(timezone: string): (value: string) => TimePoint | null {
  let clock: ZoneClock | undefined;
  return (value) => {
    if (isCalendarDate(value)) return { date: value, time: "", turn: 0, dayStart: true };
    const match = DATETIME.exec(value);
    if (!match) return null;
    const [, date = "", text = "", digits = "", zulu] = match;
    if (!isCalendarDate(date)) return null;
    const fraction = digits.replace(/0+$/, "");
    const time = (clockText: string) => (fraction === "" ? clockText : `${clockText}.${fraction}`);
    if (zulu === undefined) {
      const dayStart = text === "00:00:00" && fraction === "";
      return { date, time: time(text), turn: 0, dayStart };
    }
    const epoch = Date.parse(`${date}T${text}Z`);
    if (Number.isNaN(epoch)) return null;
    clock ??= zoneClock(timezone, { series: true });
    const here = clock.point(epoch);
    return {
      date: here.date,
      time: time(here.time),
      turn: here.turn,
      dayStart: fraction === "" && here.dayStart,
    };
  };
}

/**
 * The key two points are paired with. With `byDay` only the date counts: it is for a series where
 * all the points, on both sides, are the first instant of their day.
 */
export function timeKey(point: TimePoint, date: string, byDay: boolean): string {
  return byDay ? date : `${date} ${point.time} ${point.turn}`;
}
