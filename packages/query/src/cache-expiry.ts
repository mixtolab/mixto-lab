/**
 * When a stored result expires (F1 task 10, ADR 0041). It calculates, for a cache policy and the instant
 * the result was stored, until when it is good.
 *
 * - `duration`: the storing instant plus the duration.
 * - `daily_at`: the next time the zone's clock shows the policy's time, strictly after the storing
 *   instant. The zone is the workspace's and arrives as a parameter: none is fixed here.
 * - `manual`: does not expire (`null`). The installation puts a separate life cap on it.
 * - `none`: never good (expires at the same instant it was stored).
 *
 * Clock changes shift nothing they should not. A time that does not exist that day (the clock jumps from
 * 02:00 to 03:00) expires when the jump ends, at the first time that exists afterwards: 02:30 of that day
 * expires at 03:00 (the team decided it, decision 4 of another change). A time that happens twice (the
 * clock goes back) holds at its first occurrence if it has not passed yet, and if it has, at the second.
 */
import {
  AppError,
  type CachePolicy,
  cacheTimeMinutes,
  type ZoneClock,
  zoneClock,
} from "@mixto/core";
import { addDays, dayNumber } from "./dates";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** The instants at which the zone's clock shows that time that day, asked of the reader. */
function instantsOn(clock: ZoneClock, date: string, minutesOfDay: number): number[] {
  // That date and time read as if they were UTC: it is the clock time looked for.
  return clock.instantsAt(dayNumber(date) * DAY_MS + minutesOfDay * MINUTE_MS);
}

/**
 * The instants at which the zone's clock shows that time that day, from earliest to latest: almost
 * always one, two if the time happens twice, and if it does not exist, the instant the jump ends
 * (02:30 of a jump from 02:00 to 03:00 gives 03:00). The zone is read by the reader of
 * `@mixto/core` (ADR 0187).
 */
export function instantsAtLocalTime(
  timezone: string,
  date: string,
  minutesOfDay: number,
): number[] {
  return instantsOn(zoneClock(timezone), date, minutesOfDay);
}

/**
 * Until when a result stored at `storedAt` is good. `null` is "no expiry". A zone that does not
 * exist is a server error.
 */
export function cacheExpiresAt(policy: CachePolicy, storedAt: Date, timezone: string): Date | null {
  switch (policy.kind) {
    case "none":
      return storedAt;
    case "manual":
      return null;
    case "duration":
      return new Date(storedAt.getTime() + policy.seconds * 1000);
    case "daily_at": {
      const minutes = cacheTimeMinutes(policy.time);
      const clock = zoneClock(timezone);
      const today = clock.dateAt(storedAt.getTime());
      // Today, tomorrow and the day after: that is enough for any clock jump.
      for (let ahead = 0; ahead <= 2; ahead += 1) {
        const next = instantsOn(clock, addDays(today, ahead), minutes).find(
          (instant) => instant > storedAt.getTime(),
        );
        if (next !== undefined) return new Date(next);
      }
      throw new AppError("internal", "The next cache expiry could not be computed");
    }
  }
}
