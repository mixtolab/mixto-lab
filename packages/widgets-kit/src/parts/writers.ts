/**
 * The writers of the product, with its periods said as short as they can be and the decimals of a
 * change also in the one that is in points.
 */
import { calendarDate, periodWriter, roundAsWritten } from "@mixto/core/format";
import type { WidgetColumn, WidgetFormat } from "@mixto/widgets";
import { toNumber, type Writers, writers } from "../numbers";

const POINTS: WidgetColumn = { name: "", type: "decimal", role: "measure", format: "number" };

const isFirst = (day: Date) => day.getUTCDate() === 1;
const isLast = (day: Date) => {
  const next = new Date(day);
  next.setUTCDate(day.getUTCDate() + 1);
  return isFirst(next);
};

/** Some languages cut the name of a month with a dot: beside a figure it is only dust. */
const undotted = (text: string) => text.replace(/(\p{L})\.(?=$|[\s–-])/gu, "$1");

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
      return undotted((isYears ? years : withYear ? dated : months)(from, to));
    },
    change: (column, form, value, base, baseColumn, decimals) => {
      const found = write.change(column, form, value, base, baseColumn, decimals);
      if (!found.points || found.change === null || decimals === undefined) return found;
      const points = ((toNumber(value) ?? 0) - (toNumber(base) ?? 0)) * 100;
      const change = roundAsWritten(points, decimals);
      const say = write.of(POINTS, { signed: true, compact: false, decimals });
      return { ...found, change, text: say(change) };
    },
  };
}
