import { zoneClock } from "@mixto/core/zone-clock";

const HOUR = 3_600_000;

/** The part of the day in a time zone: morning from 5, afternoon from 12 and evening from 20. */
export function partOfDay(now: Date, timeZone: string): "morning" | "afternoon" | "evening" {
  const hours = Math.floor(zoneClock(timeZone).at(now.getTime()).wall / HOUR);
  const hour = ((hours % 24) + 24) % 24;
  if (hour < 5 || hour >= 20) return "evening";
  return hour < 12 ? "morning" : "afternoon";
}
