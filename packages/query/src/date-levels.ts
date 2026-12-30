/**
 * The periods a shape groups a date by (ADR 0330). The period of a day is that of a model
 * (`periodStart`), with the zone and the first day of the week of the workspace and a year that
 * starts in January: there is no second calendar. Here it is said which day each value of a column
 * falls on, for the rows the app has, and the same is written as data for those left in the source.
 */
import type { CommonValue } from "@mixto/connectors";
import { AppError, type PeriodLevel, type ZoneClock, zoneClock } from "@mixto/core";
import { addDays, isCalendarDate } from "./dates";
import {
  daysBetween,
  MODEL_MAX_PERIODS,
  nextPeriod,
  periodStart,
  tooLongError,
} from "./model/time";
import { badValue } from "./shape-values";

export interface DateCalendar {
  /** The zone of the workspace: on it depends which day an instant falls on. */
  readonly timezone: string;
  /** 1 Monday ... 7 Sunday. Only a week looks at it, and there it is required. */
  readonly weekStart?: number | undefined;
}

/**
 * Where the days of the other period of a comparison go: the day of the current one each is compared
 * with, or `null` if it goes in no period.
 */
export interface PlacedDates {
  /** The column the range filters. */
  readonly field: string;
  readonly day: (day: string) => string | null;
}

/** The day a date, a clock time or an instant falls on. `null` for a null. */
export function dayReader(timezone: string): (value: CommonValue) => string | null {
  let clock: ZoneClock | undefined;
  return (value) => {
    if (value === null) return null;
    if (typeof value !== "string") throw badValue("datetime");
    let day = value.slice(0, 10);
    if (value.endsWith("Z")) {
      const instant = Date.parse(`${value.slice(0, 19)}Z`);
      if (Number.isNaN(instant)) throw badValue("datetime");
      clock ??= zoneClock(timezone, { series: true });
      day = clock.dateAt(instant);
    }
    if (!isCalendarDate(day)) throw badValue("date");
    return day;
  };
}

/** The first day of the period of each day. It is asked once per distinct day. */
function periodsOf(level: PeriodLevel, { weekStart }: DateCalendar): (day: string) => string {
  if (level === "week" && weekStart === undefined) {
    throw new AppError("internal", "A date is grouped by week and the first day was not said");
  }
  const rules = { weekStart: weekStart ?? 1, yearStartMonth: 1 };
  const known = new Map<string, string>();
  return (day) => {
    let start = known.get(day);
    if (start === undefined) {
      start = periodStart(day, level, rules);
      known.set(day, start);
    }
    return start;
  };
}

/**
 * The period a value of a date column falls in, as the first day of it. With `placed`, the value is
 * of the other period of a comparison and takes the period of the day it is compared with.
 */
export function periodReader(
  level: PeriodLevel,
  calendar: DateCalendar,
  placed?: PlacedDates["day"],
): (value: CommonValue) => string | null {
  const dayOf = dayReader(calendar.timezone);
  const periodOf = periodsOf(level, calendar);
  return (value) => {
    const own = dayOf(value);
    const day = own === null || placed === undefined ? own : placed(own);
    return day === null ? null : periodOf(day);
  };
}

/**
 * How the source reads the period of a date column. It is only data: it goes into the cache key as
 * is, with the zone, the edges and the period of each stretch.
 */
export interface SourcePeriod {
  /** What the column brings: it decides how its day is read. */
  readonly from: "date" | "wall" | "instant";
  /** Where the days of an instant start. */
  readonly zone: string;
  /**
   * `labels[i]` from the day `edges[i]` up to `edges[i + 1]`, and `outside` for a date beyond them,
   * which arrived after the range was asked for. Without stretches, the day written in the value.
   */
  readonly stretches?:
    | {
        readonly edges: readonly string[];
        readonly labels: readonly (string | null)[];
        readonly outside: string;
      }
    | undefined;
}

/** What the source needs no period for: a date by day is itself. */
export const readsAsIs = (level: PeriodLevel, from: SourcePeriod["from"]): boolean =>
  level === "day" && from === "date";

/** What is known of a column to write its periods. */
export interface SourcePeriodAsked {
  readonly level: PeriodLevel;
  readonly from: SourcePeriod["from"];
  /**
   * The first and last value with rows, or `null` if there is none or the day written is enough
   * (`needsRange`).
   */
  readonly range: readonly [CommonValue, CommonValue] | null;
  readonly calendar: DateCalendar;
  readonly placed?: PlacedDates["day"] | undefined;
}

/** Whether the periods of the column can only be written knowing its first and last value. */
export const needsRange = ({
  level,
  from,
  placed,
}: Pick<SourcePeriodAsked, "level" | "from" | "placed">): boolean =>
  level !== "day" || from === "instant" || placed !== undefined;

/**
 * The periods of a column, written for the source. `null`: the column is read as it is.
 */
export function sourcePeriod(asked: SourcePeriodAsked): SourcePeriod | null {
  const { level, from, range, calendar, placed } = asked;
  if (!needsRange(asked)) {
    return readsAsIs(level, from) ? null : { from, zone: calendar.timezone };
  }
  const dayOf = dayReader(calendar.timezone);
  const periodOf = periodsOf(level, calendar);
  const first = dayOf(range?.[0] ?? null);
  const last = dayOf(range?.[1] ?? null);
  const edges: string[] = [];
  const labels: (string | null)[] = [];
  if (first !== null && last !== null) {
    if (placed === undefined) {
      let at: string | null = periodOf(first);
      while (at !== null && at <= last) {
        edges.push(at);
        labels.push(at);
        if (labels.length > MODEL_MAX_PERIODS) throw tooLongError();
        at = nextPeriod(at, level);
      }
      if (at === null) throw tooLongError();
      edges.push(at);
    } else {
      // Consecutive days that go to the same period are a single stretch.
      for (const day of daysBetween(first, last)) {
        const to = placed(day);
        const label = to === null ? null : periodOf(to);
        if (labels.length > 0 && labels.at(-1) === label) continue;
        edges.push(day);
        labels.push(label);
      }
      edges.push(addDays(last, 1));
    }
  }
  const taken = new Set(labels);
  let outside = "0001-01-01";
  while (taken.has(outside)) outside = addDays(outside, 1);
  return { from, zone: calendar.timezone, stretches: { edges, labels, outside } };
}
