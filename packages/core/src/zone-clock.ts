/**
 * The clock time of a time zone: what the clock says at an instant, how far it is ahead of UTC, at
 * which instants it reads a time and at which instant a day starts (ADR 0169 and 0187). It is only
 * arithmetic: it writes no text for people (that is `format.ts`). It is the only zone reader of the
 * product (`scripts/check-zone-reader.mjs` fails with another); the server and the browser use it,
 * so it imports nothing from `node:`. The zone always comes from the caller.
 *
 * The **clock time** is given in milliseconds, counted as if it were UTC: 1970-01-02 at 00:00 in any
 * zone is 86.400.000. A **day** is its number of days since 1970-01-01.
 *
 * For the instants of a time and the start of a day it assumes that a zone does not change its
 * offset twice between two consecutive days. If it did, one of those could come out shifted.
 */
import { AppError } from "./errors";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * The UTC midnight of a date. `Date.UTC` would read a year under 100 as one of the twentieth
 * century.
 */
function utcMidnight(year: number, month: number, day: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getTime();
}

/** The first and last day that can be written: 0001-01-01 and 9999-12-31. */
const FIRST_DAY = utcMidnight(1, 1, 1) / DAY;
const LAST_DAY = utcMidnight(9999, 12, 31) / DAY;

/**
 * What can fall on those days in some zone: none is a whole day ahead or behind. Outside of here it
 * is not even asked, and everything looked at around (two or three days) is an instant that `Date`
 * can count.
 */
const FIRST_INSTANT = (FIRST_DAY - 1) * DAY;
const LAST_INSTANT = (LAST_DAY + 2) * DAY;

function outOfRange(): AppError {
  return new AppError("validation_failed", "The date falls outside the years 0001 to 9999", {
    details: { reason: "date_out_of_range" },
  });
}

function invalidZone(): AppError {
  return new AppError("internal", "The time zone is not a valid IANA time zone", {
    details: { reason: "invalid_timezone" },
  });
}

const pad = (value: number, length = 2): string => String(value).padStart(length, "0");

/** The `YYYY-MM-DD` date of a day number. */
function dayText(day: number): string {
  const date = new Date(day * DAY);
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export interface ZoneReading {
  /** The clock time of the zone. */
  readonly wall: number;
  /** How far the zone is ahead of UTC, in milliseconds: negative to the west. */
  readonly offset: number;
}

/** An instant read whole in the zone: what whoever pairs points of a series needs. */
export interface ZonePoint extends ZoneReading {
  /** The calendar date, `YYYY-MM-DD`. */
  readonly date: string;
  /** The clock time, `HH:MM:SS`, without the milliseconds. */
  readonly time: string;
  /** 0 the first time the clock reads that time; 1 the second (the clock went back). */
  readonly turn: 0 | 1;
  /** It is the first instant of its day: that of `startOfDay`. */
  readonly dayStart: boolean;
}

export interface ZoneClock {
  /** What the clock says at an instant (milliseconds since 1970). */
  at(instant: number): ZoneReading;
  /**
   * The same, with the date and time written, the turn and whether the day starts. It looks at the
   * clock a day before and a millisecond before the instant, also outside the years 0001 to 9999:
   * the edges of the calendar are read. With the form for series, those looks fall almost always on
   * hours the series already asked about.
   */
  point(instant: number): ZonePoint;
  /** The calendar date (`YYYY-MM-DD`) that it is in the zone at an instant. */
  dateAt(instant: number): string;
  /**
   * The instants at which the clock reads a clock time, from lowest to highest: one almost always,
   * two if that time repeats (the clock went back). If it does not exist (the clock jumped over
   * it), the first instant at which the clock already passed it: with a jump from 02:00 to 03:00,
   * 02:30 gives the instant of 03:00. It never comes back empty.
   */
  instantsAt(wall: number): number[];
  /**
   * The first instant of a day. If midnight repeats, the first one; if it does not exist (the clock
   * jumps over it), the first instant that already passed it. A day that the zone skipped entirely
   * starts where the next one does.
   */
  startOfDay(day: number): number;
}

export interface ZoneClockOptions {
  /**
   * For reading many instants, like those of a series or of a column (ADR 0187). The offset is asked of `Intl` where
   * each UTC day starts and, if it is the same where the next one does, it holds for the whole day; in the day of a
   * change, the instant it changes at is found once, and holds for the rest of them. So what is asked depends on how
   * many days are read and not on how many instants. It assumes that no zone changes its offset twice within one same
   * day: of the 599 names of the time zone database, none has done it in less than two days.
   *
   * It remembers each day it asked about while the reader lives, forgetting none: what it takes up grows with the days
   * that are read, like the series itself, which is already in memory. That is why one is built per series and
   * released with it. Without this option each reading is one question, which is the cheap way for a few loose
   * instants.
   */
  readonly series?: boolean;
}

/**
 * The zone of the machine running this: the server's, or the browser's. It serves to propose a zone
 * or for the screens that do not belong to a workspace; a workspace's time is read with its zone.
 */
export function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * The name this machine gives to a zone. The same one can have several, old and new: two names are of the
 * same zone if this gives the same. It throws a `RangeError` with one it does not know.
 */
export function zoneName(timeZone: string): string {
  return new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone;
}

/**
 * Whether the zone comes by its name: it starts with a letter. `Intl` also reads an offset
 * (`+05:30`, `-03`, with either of the two minus signs), but there are engines (Postgres) that
 * understand its sign backwards, and an offset knows nothing about daylight saving changes.
 */
export function isZoneName(timeZone: string): boolean {
  return /^[A-Za-z]/.test(timeZone);
}

/** Whether the machine knows the zone (an IANA name, an alias like `UTC` or an offset). */
export function isKnownTimeZone(timeZone: string): boolean {
  try {
    zoneClock(timeZone);
    return true;
  } catch {
    return false;
  }
}

/**
 * The reader of a zone. Building it is the expensive part: it is built once and asked many times. A
 * zone the machine does not know is an `AppError` with the reason `invalid_timezone`; an instant, a
 * time or a day outside the years 0001 to 9999 in that zone, one with the reason
 * `date_out_of_range`.
 */
export function zoneClock(timeZone: string, options: ZoneClockOptions = {}): ZoneClock {
  let format: Intl.DateTimeFormat;
  try {
    // The language only decides how the parts are written; they are read by their type, not by
    // their order.
    format = new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
      timeZone,
      hourCycle: "h23",
      era: "short",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
  } catch {
    throw invalidZone();
  }

  /** The clock time asked of `Intl`, also that of an instant outside the years that are given. */
  const ask = (instant: number): number => {
    const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
    for (const part of format.formatToParts(instant)) parts[part.type] = part.value;
    const year = Number(parts.year);
    return (
      utcMidnight(parts.era === "BC" ? 1 - year : year, Number(parts.month), Number(parts.day)) +
      Number(parts.hour) * HOUR +
      Number(parts.minute) * MINUTE +
      Number(parts.second) * SECOND +
      (((instant % SECOND) + SECOND) % SECOND)
    );
  };

  const wallOf = options.series === true ? byDay(ask) : ask;

  const checkInstant = (instant: number): void => {
    if (!Number.isInteger(instant) || instant < FIRST_INSTANT || instant >= LAST_INSTANT) {
      throw outOfRange();
    }
  };

  const checkDay = (day: number): void => {
    if (!Number.isInteger(day) || day < FIRST_DAY || day > LAST_DAY) throw outOfRange();
  };

  const at = (instant: number): ZoneReading => {
    checkInstant(instant);
    const wall = wallOf(instant);
    checkDay(Math.floor(wall / DAY));
    return { wall, offset: wall - instant };
  };

  /** The instants of a clock time of a day that can be written. */
  const instantsOf = (wall: number): number[] => {
    // The time with each of the offsets that apply near it.
    const candidates = new Set<number>();
    for (const shift of [-2, -1, 0, 1, 2]) {
      const near = wall + shift * DAY;
      candidates.add(wall - (wallOf(near) - near));
    }
    const exact = [...candidates].filter((instant) => wallOf(instant) === wall);
    if (exact.length > 0) return exact.sort((a, b) => a - b);
    // That time does not exist. The first instant that already passed it is searched by halves; it
    // is fewer than 30 steps.
    let before = wall - 3 * DAY;
    let after = wall + 3 * DAY;
    while (after - before > 1) {
      const middle = Math.floor((before + after) / 2);
      if (wallOf(middle) < wall) before = middle;
      else after = middle;
    }
    return [after];
  };

  return {
    at,
    point(instant) {
      const { wall, offset } = at(instant);
      // If a day earlier the clock was further ahead, it went back in between: it is the second
      // turn if that same setback had already read this time earlier.
      const dayBefore = instant - DAY;
      const setBack = wallOf(dayBefore) - dayBefore - offset;
      const turn: 0 | 1 = setBack > 0 && wallOf(instant - setBack) === wall ? 1 : 0;
      const day = Math.floor(wall / DAY);
      const dayStart = turn === 0 && Math.floor(wallOf(instant - 1) / DAY) < day;
      const clock = new Date(wall);
      const time = `${pad(clock.getUTCHours())}:${pad(clock.getUTCMinutes())}:${pad(clock.getUTCSeconds())}`;
      return { wall, offset, date: dayText(day), time, turn, dayStart };
    },
    dateAt(instant) {
      return dayText(Math.floor(at(instant).wall / DAY));
    },
    instantsAt(wall) {
      if (!Number.isInteger(wall)) throw outOfRange();
      checkDay(Math.floor(wall / DAY));
      return instantsOf(wall);
    },
    startOfDay(day) {
      checkDay(day);
      return Math.min(...instantsOf(day * DAY));
    },
  };
}

/** The clock time with the offset asked where each UTC day starts, and where it changed in it (see `series`). */
function byDay(ask: (instant: number) => number): (instant: number) => number {
  const offsets = new Map<number, number>();
  const offsetAt = (day: number): number => {
    const known = offsets.get(day);
    if (known !== undefined) return known;
    const offset = ask(day * DAY) - day * DAY;
    offsets.set(day, offset);
    return offset;
  };
  const changes = new Map<number, number>();
  /** The first instant of a day at which its offset is no longer the one it started with. */
  const changeIn = (day: number, started: number): number => {
    const known = changes.get(day);
    if (known !== undefined) return known;
    let before = day * DAY;
    let after = before + DAY;
    while (after - before > 1) {
      const middle = Math.floor((before + after) / 2);
      if (ask(middle) - middle === started) before = middle;
      else after = middle;
    }
    changes.set(day, after);
    return after;
  };
  return (instant) => {
    const day = Math.floor(instant / DAY);
    const [started, next] = [offsetAt(day), offsetAt(day + 1)];
    return instant + (started === next || instant < changeIn(day, started) ? started : next);
  };
}
