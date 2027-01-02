/**
 * The moments a piece looks at (ADR 0411): the dates as they come or, if somebody asked for it, the
 * weeks, months, quarters or years they make. Everything that is said («in 16 months», «3 weeks in a
 * row») comes from here, so none of it supposes how often the data arrives.
 *
 * What is not whole is not looked at against what is: a month that began three days ago always falls.
 */
import { zoneClock } from "@mixto/core/zone-clock";
import {
  type DateStep,
  dayOf,
  isDay,
  lastDayOf,
  MOST_STEPS,
  monthAfter,
  nextOf,
  numberOf,
} from "@mixto/widgets-kit/date-steps";
import type { Level } from "./options";

/** What each moment lasts. `step`: they are uneven, and each one is just «a time». */
export type Step = DateStep | "hour" | "step";

export interface Moment {
  /** Its first and its last day. */
  readonly from: string;
  readonly to: string;
  /** The value of the first of its dates, as it came: what is only a time is written with it. */
  readonly raw: unknown;
}

export interface Times {
  readonly step: Step;
  /** From the first one to the last. One that did not come is there too, when they are even. */
  readonly moments: readonly Moment[];
  /** In which moment each date falls, by its text. One that is not looked at is not here. */
  readonly placeOf: ReadonlyMap<string, number>;
  /** More than one date may fall in the same moment: their figures have to be gathered. */
  readonly gathered: boolean;
  /** The last one is not whole. `out`: it was left out, and it is not among the moments. */
  readonly open: { readonly moment: Moment; readonly out: boolean } | null;
  /**
   * What came of the days that were chosen. `part`: only one that is not whole, so it is the last one
   * all the same, and it is compared with none. `none`: nothing, and the last one is from before.
   */
  readonly chosen: "whole" | "part" | "none";
  /** It was asked for by a level it cannot be looked at, and it is looked at as it comes. */
  readonly asked: {
    readonly level: Exclude<Level, "auto">;
    readonly why: "dates" | "figure";
  } | null;
}

export interface TimesAsked {
  readonly dates: readonly unknown[];
  readonly level: Level;
  /** Whether the figures can be put together: a total can, an average of averages cannot. */
  readonly gathers: boolean;
  /** 1, Monday; 7, Sunday. */
  readonly weekStart: number;
  readonly timeZone?: string | undefined;
  /** The first of the days that were chosen, when it looks before them; without it, all of them are. */
  readonly from?: string | null | undefined;
  /** The last day that is looked at; what comes after it is not there. */
  readonly until?: string | null | undefined;
  /** Since when the source was asked: without it, since the first date. */
  readonly since?: string | null | undefined;
  readonly today?: string | undefined;
  /** What to do with the last one while it is not whole. */
  readonly running: "out" | "in";
}

const HOUR_MS = 3_600_000;
const ZONED = /(?:Z|[+-]\d{2}:?\d{2})$/i;
const MIDNIGHT = /^\d{4}-\d{2}-\d{2}(?:[T ]00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)?)?$/;

/** The levels whose dates fall whole inside each of the longer ones. A week falls in two months. */
const INSIDE: Readonly<Record<Step, readonly DateStep[]>> = {
  hour: ["day", "week", "month", "quarter", "year"],
  step: ["day", "week", "month", "quarter", "year"],
  day: ["week", "month", "quarter", "year"],
  week: [],
  month: ["quarter", "year"],
  quarter: ["year"],
  year: [],
};

interface Dated {
  readonly raw: unknown;
  readonly key: string;
  readonly day: string;
  readonly at: number;
}

/** The dates in order, each one once. What is not a date is not here. */
function datesOf(given: readonly unknown[], timeZone: string | undefined): readonly Dated[] {
  const texts = new Map<string, unknown>();
  for (const raw of given) {
    const key = raw instanceof Date ? raw.toISOString() : String(raw);
    if (typeof raw !== "string" && !(raw instanceof Date)) continue;
    if (!texts.has(key) && isDay(key.slice(0, 10))) texts.set(key, raw);
  }
  // Days that came as an instant are days: no zone moves them to the one before.
  const whole = [...texts.keys()].every((key) => MIDNIGHT.test(key));
  const clock = whole || timeZone === undefined ? null : zoneClock(timeZone);
  const found = [...texts].map(([key, raw]): Dated => {
    const at = Date.parse(ZONED.test(key) || whole ? key : `${key.replace(" ", "T")}Z`);
    const day = clock && ZONED.test(key) ? clock.dateAt(at) : key.slice(0, 10);
    return { raw, key, day, at: Number.isNaN(at) ? Date.parse(day) : at };
  });
  return found.sort((a, b) => a.at - b.at);
}

/** What most of the gaps between some dates are, in their order of size. */
function gapAt(days: readonly string[], part: number): number {
  const gaps = days
    .slice(1)
    .map((day, at) => numberOf(day) - numberOf(days[at] ?? day))
    .sort((a, b) => a - b);
  return gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * part))] ?? 1;
}

const MOST = 0.8;
/** Shops that close on Sundays and offices that close on weekends still go day by day. */
const DAYS_OFF = 4;

function stepOf(dates: readonly Dated[]): Step {
  const days = [...new Set(dates.map(({ day }) => day))];
  if (days.length < dates.length) {
    const gaps = dates.slice(1).map(({ at }, before) => at - (dates[before]?.at ?? at));
    return gaps.filter((gap) => gap === HOUR_MS).length >= gaps.length * MOST ? "hour" : "step";
  }
  if (days.length < 2) return "step";
  const all = (of: (day: string) => boolean) => days.every(of);
  if (all((day) => day.endsWith("-01-01"))) return "year";
  if (all((day) => day.endsWith("-01"))) {
    return all((day) => (Number(day.slice(5, 7)) - 1) % 3 === 0) ? "quarter" : "month";
  }
  const gaps = days.slice(1).map((day, at) => numberOf(day) - numberOf(days[at] ?? day));
  const most = (from: number, to: number) =>
    gaps.filter((gap) => gap >= from && gap <= to).length >= gaps.length * MOST;
  if (gaps.every((gap) => gap % 7 === 0) && most(7, 7)) return "week";
  if (most(1, DAYS_OFF)) return "day";
  // The last day of each month, for example.
  if (most(28, 31)) return "month";
  if (most(89, 92)) return "quarter";
  return most(365, 366) ? "year" : "step";
}

/** The first day of the week, the month, the quarter or the year of a day. */
function startOf(day: string, level: DateStep, weekStart: number): string {
  if (level === "day") return day;
  if (level === "year") return `${day.slice(0, 4)}-01-01`;
  if (level === "month") return `${day.slice(0, 7)}-01`;
  if (level === "quarter") return monthAfter(day, -((Number(day.slice(5, 7)) - 1) % 3));
  const number = numberOf(day);
  // The first of January of 1970 was a Thursday.
  return dayOf(number - ((((number + 4 - weekStart) % 7) + 7) % 7));
}

/** Those between the first and the last that did not come: what was before is not the one before. */
function withHoles(moments: readonly Moment[], step: Step): readonly Moment[] {
  if (step === "day" || step === "hour" || step === "step") return moments;
  const [first, last] = [moments[0], moments.at(-1)];
  if (!first || !last || moments.length < 2) return moments;
  const known = new Map(moments.map((moment) => [moment.from, moment]));
  const all: Moment[] = [];
  for (let from = first.from; from <= last.from; from = nextOf(from, step)) {
    if (all.length === MOST_STEPS) return moments;
    all.push(known.get(from) ?? { from, to: lastDayOf(from, step), raw: null });
  }
  // One of them is not where its step says: they are not even, and none can be added.
  return moments.every(({ from }) => all.some((one) => one.from === from)) ? all : moments;
}

/** The date that would come before one, or after it, if none was missing. */
function besideOf(day: string, own: Step, way: 1 | -1, usual: number): string {
  const months = own === "month" ? 1 : own === "quarter" ? 3 : 0;
  // Not every month lasts the same: they are counted, and not their days.
  return months > 0 ? monthAfter(day, way * months) : dayOf(numberOf(day) + way * usual);
}

export function timesOf(asked: TimesAsked): Times {
  const { level, gathers, weekStart, until = null, since = null, today, running } = asked;
  const isChosen = (moment: Moment | undefined) =>
    moment !== undefined && moment.to >= (asked.from ?? moment.to);
  const dates = datesOf(asked.dates, asked.timeZone).filter(
    ({ day }) => until === null || day <= until,
  );
  const own = stepOf(dates);
  const inside = level !== "auto" && INSIDE[own].includes(level);
  const wanted = level !== "auto" && inside && gathers ? level : null;
  const missed =
    level === "auto" || level === own || wanted !== null || dates.length < 2
      ? null
      : { level, why: inside ? ("figure" as const) : ("dates" as const) };
  const step: Step = wanted ?? own;

  const moments: Moment[] = [];
  const keys: string[][] = [];
  for (const { raw, key, day } of dates) {
    const from = wanted === null ? day : startOf(day, wanted, weekStart);
    const last = moments.at(-1);
    if (wanted !== null && last?.from === from) {
      keys.at(-1)?.push(key);
      continue;
    }
    moments.push({ from, to: endOf(from, step, wanted !== null), raw });
    keys.push([key]);
  }

  const days = [...new Set(dates.map(({ day }) => day))];
  const usual = gapAt(days, 0.9);
  const [firstDay, lastDay] = [days[0], days.at(-1)];
  const [first, last] = [moments[0], moments.at(-1)];
  // If another date fits in it, before the first one or after the last, it is not whole.
  const late =
    wanted !== null &&
    first !== undefined &&
    firstDay !== undefined &&
    !(since !== null && since <= first.from) &&
    besideOf(firstDay, own, -1, usual) >= first.from;
  const short =
    last !== undefined &&
    lastDay !== undefined &&
    step !== "hour" &&
    step !== "step" &&
    ((until !== null && last.to > until) ||
      (today !== undefined && last.to >= today && last.from <= today) ||
      (wanted !== null && besideOf(lastDay, own, 1, usual) <= last.to));
  const isLeft = short && running === "out" && moments.length > 1;
  // Without it, what would be told is of a time that nobody chose.
  const alone = isLeft && isChosen(last) && !isChosen(moments.at(-2));
  const out = isLeft && !alone;
  const kept = moments.slice(late && moments.length > 2 ? 1 : 0, out ? -1 : undefined);
  const all = withHoles(kept, step);
  const at = new Map(all.map((moment, place) => [moment, place]));
  return {
    step,
    moments: all,
    placeOf: new Map(
      moments.flatMap((moment, place) => {
        const to = at.get(moment);
        return to === undefined ? [] : (keys[place] ?? []).map((key) => [key, to] as const);
      }),
    ),
    gathered: wanted !== null,
    open: short && last ? { moment: last, out } : null,
    chosen: alone ? "part" : last === undefined || isChosen(last) ? "whole" : "none",
    asked: missed,
  };
}

/** The last day of a moment. One that is told by its last day, and not by its first, is that day. */
function endOf(from: string, step: Step, isStart: boolean): string {
  if (step === "hour" || step === "step" || step === "day") return from;
  return isStart || step === "week" || from.endsWith("-01") ? lastDayOf(from, step) : from;
}

/** Those that fall in some days, whole or in part, by the text they are looked for with. */
export function datesIn(
  given: readonly unknown[],
  { from, to }: { readonly from: string; readonly to: string },
  timeZone: string | undefined,
): ReadonlySet<string> {
  const dates = datesOf(given, timeZone);
  const own = stepOf(dates);
  return new Set(
    dates.flatMap(({ key, day }) => (day <= to && endOf(day, own, false) >= from ? [key] : [])),
  );
}

/** The text a date is looked for with in `placeOf`. */
export const keyOf = (raw: unknown): string =>
  raw instanceof Date ? raw.toISOString() : String(raw);

/** Where the moment that another one is compared with is: the one before, or the same one some time ago. */
export function baseOf(
  { moments, step }: Pick<Times, "moments" | "step">,
  against: "previous" | "week" | "year",
): readonly (number | null)[] {
  const places = new Map(moments.map(({ from }, at) => [from, at]));
  const before = (at: number) => (at > 0 ? at - 1 : null);
  return moments.map(({ from }, at) => {
    if (against === "week" && step === "day") {
      return places.get(dayOf(numberOf(from) - 7)) ?? null;
    }
    if (against !== "year" || step === "hour" || step === "step" || step === "year") {
      return before(at);
    }
    // The same week of the year before is 52 weeks away: that way it starts on the same day.
    if (step === "week") return places.get(dayOf(numberOf(from) - 364)) ?? null;
    const same = `${String(Number(from.slice(0, 4)) - 1).padStart(4, "0")}${from.slice(4)}`;
    return places.get(same) ?? null;
  });
}
