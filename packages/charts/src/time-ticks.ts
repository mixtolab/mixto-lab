/**
 * Where the marks of a time axis fall in the workspace's time zone (ADR 0169): at the round hour,
 * midnight or the start of week, month, quarter or year **of that zone**. It is only calculations:
 * it writes no text and does not know the library (`time-scale.ts` delivers them to it). The clock
 * time and the start of each day are given by the zone reader of `@mixto/core` (`zone-clock.ts`).
 *
 * It assumes that a zone does not change its offset from UTC twice on the same day. If it did, a
 * mark of that day could be shifted or missing. Each mark would still write the time it really
 * points at, and no data is touched.
 */
import { type GRANULARITIES, type ZoneClock, zoneClock } from "@mixto/core";

export interface TickCalendar {
  /** IANA zone. */
  readonly timeZone: string;
  /** First day of the week: 1 Monday ... 7 Sunday. */
  readonly weekStart: number;
}

export type TickUnit = "millisecond" | "second" | "minute" | (typeof GRANULARITIES)[number];

export interface TickStep {
  readonly unit: TickUnit;
  readonly count: number;
  /** How long it lasts roughly: it only serves to choose the step. */
  readonly length: number;
}

/** Cap of marks: the step is never so fine that the axis asks for more (except a few midnights). */
export const MAX_TIME_TICKS = 1_000;

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Years 0001 to 9999, with a margin so that no zone goes out. */
const EARLIEST = Date.parse("0001-01-03T00:00:00Z");
const LATEST = Date.parse("9999-12-29T00:00:00Z");

const steps = (unit: TickUnit, length: number, counts: readonly number[]): TickStep[] =>
  counts.map((count) => ({ unit, count, length: count * length }));

/** From fine to coarse. The steps of hour, minute and second divide the one that follows them. */
const LADDER: readonly TickStep[] = [
  ...steps("millisecond", 1, [1, 2, 5, 10, 20, 50, 100, 200, 500]),
  ...steps("second", SECOND, [1, 2, 5, 10, 15, 20, 30]),
  ...steps("minute", MINUTE, [1, 2, 5, 10, 15, 20, 30]),
  ...steps("hour", HOUR, [1, 2, 3, 4, 6, 12]),
  ...steps("day", DAY, [1, 2, 4]),
  ...steps("week", 7 * DAY, [1, 2]),
  ...steps("month", 31 * DAY, [1, 2]),
  ...steps("quarter", 92 * DAY, [1, 2]),
  ...steps("year", 366 * DAY, [1, 2, 5, 10, 20, 50, 100, 200, 500, 1_000, 2_000, 5_000]),
];

const COARSEST = LADDER[LADDER.length - 1] as TickStep;

/** A step may be up to a tenth shorter than asked: 6 and a half days in 6 are days. */
const SLACK = 0.9;

/**
 * The step for a stretch, given how much there should be between two marks (the library calculates
 * it with `splitNumber`, `minInterval` and `maxInterval`).
 */
export function tickStep(span: number, wanted: number): TickStep {
  const least = Math.max(wanted, span / (MAX_TIME_TICKS * SLACK)) * SLACK;
  return LADDER.find((step) => step.length >= least) ?? COARSEST;
}

const modulo = (value: number, divisor: number) => ((value % divisor) + divisor) % divisor;

/** The calendar day (since 1970-01-01) the zone is on at an instant. */
const dayOf = (zone: ZoneClock, instant: number) => Math.floor(zone.at(instant).wall / DAY);

/** The first day of a month, counting the months since January of year 0. */
function firstOfMonth(months: number): number {
  const date = new Date(0);
  // `setUTCFullYear` does not read a year below 100 as of the twentieth century.
  date.setUTCFullYear(Math.floor(months / 12), modulo(months, 12), 1);
  return date.getTime() / DAY;
}

/** The stretches of `[from, to]` in which the offset from UTC does not change. */
function stretches(zone: ZoneClock, from: number, to: number) {
  const offset = (instant: number) => zone.at(instant).offset;
  const found: Array<{ from: number; offset: number }> = [{ from, offset: offset(from) }];
  let at = from;
  let current = offset(from);
  while (at < to) {
    const next = Math.min(at + DAY, to);
    const then = offset(next);
    if (then !== current) {
      let before = at;
      let after = next;
      while (after - before > 1) {
        const middle = Math.floor((before + after) / 2);
        if (offset(middle) === current) before = middle;
        else after = middle;
      }
      found.push({ from: after, offset: then });
      current = then;
    }
    at = next;
  }
  return found;
}

/**
 * Inside a day. The clock is walked stretch by stretch: the hour that repeats gives its two marks
 * and the one that does not exist, none.
 */
function clockTicks(zone: ZoneClock, from: number, to: number, every: number): number[] {
  const parts = stretches(zone, from, to);
  const found: number[] = [];
  for (const [index, part] of parts.entries()) {
    const end = parts[index + 1]?.from ?? to + 1;
    let tick = Math.ceil((part.from + part.offset) / every) * every - part.offset;
    for (; tick < end; tick += every) found.push(tick);
  }
  return found;
}

/** From a day on: the date of each mark, as days since 1970-01-01. */
function calendarDays(step: TickStep, weekStart: number, first: number, last: number): number[] {
  const found: number[] = [];
  if (step.unit === "day" || step.unit === "week") {
    const every = step.unit === "week" ? 7 * step.count : step.count;
    // 1970-01-01 was a Thursday (4). Counting is always from the same day: on zooming or moving the
    // axis, the marks do not change place.
    const anchor = step.unit === "week" ? modulo(weekStart - 4, 7) : 0;
    let day = first - modulo(first - anchor, every);
    for (; day <= last; day += every) found.push(day);
    return found;
  }
  const months = { month: 1, quarter: 3, year: 12 }[step.unit as "month" | "quarter" | "year"];
  const every = months * step.count;
  const start = new Date(first * DAY);
  const index = start.getUTCFullYear() * 12 + start.getUTCMonth();
  for (let month = index - modulo(index, every); ; month += every) {
    const day = firstOfMonth(month);
    if (day > last) return found;
    found.push(day);
  }
}

/**
 * The marks of `[from, to]`, from smallest to largest and without repeating. `wanted` is how much
 * there should be between two. Outside the years that can be written there are no marks.
 *
 * The edges are real numbers: the axis starts and ends where the data does, and an instant may
 * bring a fraction of a millisecond (a data item with microseconds, a count with seconds). A mark
 * is a whole millisecond, so the clock calculations are done with the first and last whole
 * millisecond of the stretch: the zone reader only reads whole milliseconds.
 */
export function timeTicks(
  from: number,
  to: number,
  wanted: number,
  calendar: TickCalendar,
): { unit: TickUnit; values: number[] } {
  const step = tickStep(to - from, wanted);
  const low = Math.ceil(from);
  const high = Math.floor(to);
  if (!(low >= EARLIEST && high <= LATEST && low < high)) return { unit: step.unit, values: [] };
  const zone = zoneClock(calendar.timeZone);
  let values: number[];
  if (step.length < DAY) {
    values = clockTicks(zone, low, high, step.length);
    if (step.unit === "hour") {
      // Each day starts with its mark, also the one that has no midnight.
      for (let day = dayOf(zone, low); day <= dayOf(zone, high); day += 1) {
        values.push(zone.startOfDay(day));
      }
    }
  } else {
    // A day of margin on each side. A long step starts earlier: those days are discarded without
    // asking for them, since they may fall before year 1.
    const first = dayOf(zone, low) - 1;
    values = calendarDays(step, calendar.weekStart, first, dayOf(zone, high) + 1)
      .filter((day) => day >= first)
      .map((day) => zone.startOfDay(day));
  }
  // A day the zone skipped whole starts at the same instant as the next one.
  const unique = new Set(values.filter((value) => value >= low && value <= high));
  return { unit: step.unit, values: [...unique].sort((a, b) => a - b) };
}

/** What changes at a mark relative to the one before it. At the first, everything. */
export interface TickTurn {
  readonly newYear: boolean;
  readonly newDay: boolean;
  /** The mark is the instant its day starts, which is not always midnight. */
  readonly startOfDay: boolean;
}

export function tickTurns(values: readonly number[], calendar: TickCalendar): TickTurn[] {
  const zone = zoneClock(calendar.timeZone);
  let before: { readonly day: number; readonly year: number } | null = null;
  return values.map((value) => {
    const day = dayOf(zone, value);
    const year = new Date(day * DAY).getUTCFullYear();
    const turn = {
      newYear: year !== before?.year,
      newDay: day !== before?.day,
      startOfDay: zone.startOfDay(day) === value,
    };
    before = { day, year };
    return turn;
  });
}
