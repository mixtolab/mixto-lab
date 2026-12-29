/** How much is sold on a day with respect to a normal one, in percent. Integers only. */
import { eventsOn, holidayOn } from "./calendar";
import { civilDate, weekday } from "./time";

const BY_WEEKDAY = [90, 85, 90, 100, 125, 150, 115] as const;
const BY_MONTH = [95, 80, 100, 90, 105, 110, 105, 90, 95, 100, 110, 150] as const;

export function demandPercent(day: number, online: boolean): number {
  let percent = Math.trunc(
    ((BY_WEEKDAY[weekday(day)] ?? 100) * (BY_MONTH[civilDate(day).month - 1] ?? 100)) / 100,
  );
  for (const event of eventsOn(day)) {
    if (!event.onlyOnline || online) {
      percent = Math.trunc((percent * event.demandPercent) / 100);
    }
  }
  if (!online && holidayOn(day) !== undefined) percent = Math.trunc(percent / 2);
  return percent;
}
