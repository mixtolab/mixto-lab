import { zoneClock } from "@mixto/core/zone-clock";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** What day it is where the page is looked at from; `undefined`, it is not known. */
export function todayIn(timeZone: string | undefined, now = Date.now()): string | undefined {
  if (timeZone === undefined) return undefined;
  try {
    const day = zoneClock(timeZone).dateAt(now);
    return DAY.test(day) ? day : undefined;
  } catch {
    return undefined;
  }
}
