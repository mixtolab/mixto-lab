/// <reference path="./lang.d.ts" />
/**
 * The marks of a time axis are calculated by the layer in the workspace's zone (`time-ticks.ts`).
 * The library chooses them with the zone of the machine that draws, and its public way of fixing
 * them (`axisLabel.customValues` and `axisTick.customValues`) is a still list: on zooming or on
 * hiding a series from the legend, the axis changes stretch and the ones outside are discarded, so
 * it may be left with none. That is why the answer is given where the library asks for them
 * (`getTicks` of its time scale), with the stretch the axis has at that moment (ADR 0169).
 *
 * The calendar travels with each chart in `useUTC`, the only key of the option the library hands to
 * the scale as it comes. The layer does not let an option write it.
 *
 * It touches an internal piece of the exact version `package.json` fixes (6.1.0). If another
 * version changes it, `time-ticks.test.ts` goes red, or this file does not find the method and
 * fails on loading. No data is at stake.
 */
import TimeScale from "echarts/lib/scale/Time.js";
import { type TickCalendar, type TickUnit, tickTurns, timeTicks } from "./time-ticks";

/** The key with which the calendar goes inside `useUTC`. */
const CALENDAR = "mxCalendar";

/** The value of `useUTC` with which a chart asks for its marks in a zone. */
export function calendarOption(calendar: TickCalendar) {
  return { [CALENDAR]: calendar };
}

function calendarOf(value: unknown): TickCalendar | undefined {
  return value !== null && typeof value === "object"
    ? (value as { [CALENDAR]?: TickCalendar })[CALENDAR]
    : undefined;
}

/** The library labels with its own units: a week is a day, and a quarter, a month. */
const LIBRARY_UNIT = {
  millisecond: "millisecond",
  second: "second",
  minute: "minute",
  hour: "hour",
  day: "day",
  week: "day",
  month: "month",
  quarter: "month",
  year: "year",
} as const satisfies Record<TickUnit, string>;

const prototype = TimeScale.prototype;
const original = prototype.getTicks;
if (typeof original !== "function") {
  throw new Error("charts: the time scale of this library version has no getTicks");
}

prototype.getTicks = function (options) {
  const calendar = calendarOf(this._useUTC);
  // Without a zone (the browser does not know the workspace's) there are no marks to calculate:
  // each label says there is no zone. And without an interval the library has not built the axis
  // yet.
  if (!calendar || !this._interval) return original.call(this, options);
  const [from, to] = this.getExtent();
  const { unit, values } = timeTicks(from, to, this._approxInterval, calendar);
  const time = { level: 0, upperTimeUnit: LIBRARY_UNIT[unit], lowerTimeUnit: LIBRARY_UNIT[unit] };
  // The library hands `time` to whoever writes the label (`value-format.ts`).
  const turns = tickTurns(values, calendar);
  const ticks: ReturnType<typeof original> = values.map((value, index) => ({
    value,
    time: { ...time, mark: { unit: LIBRARY_UNIT[unit], ...turns[index] } },
  }));
  // The library also gives the edges of the axis, whose label it hides. Without them the first mark
  // is the outermost, and it is kept when it touches the next one (`showMinLabel`): it says the day.
  return ticks;
};
