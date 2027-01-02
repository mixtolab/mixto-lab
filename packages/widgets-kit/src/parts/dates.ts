/** The names of some dates that stand for a whole day, month or year each, as short as they can be. */
import type { WidgetColumn } from "@mixto/widgets";
import { evenDates, isDay, lastDayOf } from "../date-steps";
import type { Writers } from "../numbers";

/** Each one is a whole period, and its year is said when they are of two; `null`, they are not that. */
export function dateNames(
  values: readonly unknown[],
  column: WidgetColumn | undefined,
  write: Pick<Writers, "of" | "range">,
): ((value: unknown) => string) | null {
  const even = evenDates(values);
  if (even === null || !values.every(isDay)) return null;
  const { step } = even;
  const withYear = step !== "year" && new Set(values.map((day) => day.slice(0, 4))).size > 1;
  return (value) =>
    isDay(value) ? write.range(value, lastDayOf(value, step), withYear) : write.of(column)(value);
}
