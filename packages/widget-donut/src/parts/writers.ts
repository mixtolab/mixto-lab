/** The writers of the product, with its periods said as short as they can be. */
import { calendarDate, periodWriter } from "@mixto/core/format";
import type { WidgetFormat } from "@mixto/widgets";
import { type Writers, writers } from "@mixto/widgets-kit/numbers";

const isFirst = (day: Date) => day.getUTCDate() === 1;
const isLast = (day: Date) => {
  const next = new Date(day);
  next.setUTCDate(day.getUTCDate() + 1);
  return isFirst(next);
};

/** Whole years are said by their number and whole months by their name: «2026», «Jan – Mar». */
export function partsWriters(format: WidgetFormat): Writers {
  const write = writers(format);
  const years = periodWriter(format.environment, { year: "numeric" });
  const months = periodWriter(format.environment, { month: "short" });
  const dated = periodWriter(format.environment, { month: "short", year: "numeric" });
  return {
    ...write,
    range: (from, to, withYear) => {
      const [start, end] = [calendarDate(from), calendarDate(to)];
      if (start === null || end === null || !isFirst(start) || !isLast(end)) {
        return write.range(from, to, withYear);
      }
      const isYears = start.getUTCMonth() === 0 && end.getUTCMonth() === 11;
      return (isYears ? years : withYear ? dated : months)(from, to);
    },
  };
}
