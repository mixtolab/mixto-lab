/**
 * What whoever builds the page says of the two axes, over the option that draws them (ADR 0336): the
 * titles, whether the names are written and whether the lines of the values go behind. Where the
 * axis starts and ends is of the bars too, so `seriesOption` does it (`reach`).
 */
import type { ChartOption } from "@mixto/charts";
import type { BarOptions } from "./options";

export type AxesAsked = Pick<
  BarOptions,
  "horizontal" | "valueTitle" | "showCategories" | "categoryTitle" | "gridLines"
>;

const titled = (title: string) => (title === "" ? {} : { name: title, nameLocation: "middle" });

const isAxis = (given: unknown): given is Record<string, unknown> =>
  typeof given === "object" && given !== null && !Array.isArray(given);

/** Only the first one: a second value axis is of other units, and has no lines of its own. */
function overFirst(axis: unknown, more: Record<string, unknown>): unknown {
  if (Array.isArray(axis)) {
    const all: readonly unknown[] = axis;
    return all.map((one, at) => (at === 0 ? overFirst(one, more) : one));
  }
  return isAxis(axis) ? { ...axis, ...more } : axis;
}

export function withAxes(option: ChartOption, asked: AxesAsked): ChartOption {
  const [names, values] = asked.horizontal
    ? (["yAxis", "xAxis"] as const)
    : (["xAxis", "yAxis"] as const);
  return {
    ...option,
    [names]: overFirst(option[names], {
      ...titled(asked.categoryTitle),
      ...(asked.showCategories ? {} : { axisLabel: { show: false }, axisTick: { show: false } }),
    }),
    [values]: overFirst(option[values], {
      ...titled(asked.valueTitle),
      ...(asked.gridLines ? {} : { splitLine: { show: false } }),
    }),
  };
}
