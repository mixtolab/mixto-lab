/**
 * The tip of a bar is rounded and its base, straight on the axis (ADR 0198 and 0215). A theme
 * cannot say it: it does not know whether the bar grows up or sideways. Here each series of bars
 * receives the radius of its corners according to where it grows.
 *
 * In a stack, the tip is that of the last part that grows toward each side (`roundStackEnds`):
 * those below are straight, separated by their border.
 */
import { chartScale } from "@mixto/core";

/** What is used of the library's model. */
export interface BarShapeModels {
  eachSeriesByType(
    type: "bar",
    each: (series: {
      option: { stack?: unknown; itemStyle?: object };
      /** The category axis: if it is horizontal, the bars grow upwards. */
      getBaseAxis(): { isHorizontal(): boolean };
    }) => void,
  ): void;
}

const R = chartScale.barRadius;
/** The four corners, from top left and clockwise. */
const UP = [R, R, 0, 0];
const SIDEWAYS = [0, R, R, 0];

export function roundBarEnds(models: BarShapeModels): void {
  models.eachSeriesByType("bar", (series) => {
    const stacked = series.option.stack !== undefined && series.option.stack !== null;
    if (stacked) return;
    const borderRadius = series.getBaseAxis().isHorizontal() ? UP : SIDEWAYS;
    // A new object: the one there may be the theme's own, which all the series share.
    series.option.itemStyle = { ...series.option.itemStyle, borderRadius };
  });
}

type Dict = Record<string, unknown>;

const isDict = (value: unknown): value is Dict =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Where a negative bar grows: the tip is on the other side. */
const DOWN = [0, 0, R, R];
const BACKWARDS = [R, 0, 0, R];

const amount = (item: unknown): number => {
  const value = isDict(item) ? item.value : item;
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
};

/**
 * The tip of each stack: in each category, the last part above zero takes the top corners (or the
 * right ones) and the last below zero, the bottom ones (or the left ones). It is decided with the
 * whole option, before drawing: the library does not know which part ended up last. If the
 * library's legend turns that part off, the stack is left with a straight tip until it comes back.
 * It receives the option that goes to the library and returns another one: that of whoever gave it
 * is not touched.
 */
export function roundStackEnds<O extends Dict>(option: O): O {
  if (!Array.isArray(option.series)) return option;
  const series = option.series.map((one: unknown) => (isDict(one) ? one : {}));
  // With the categories on the vertical axis, the bars grow sideways.
  const [categories] = Array.isArray(option.yAxis) ? option.yAxis : [option.yAxis];
  const horizontal = isDict(categories) && categories.type === "category";
  const stackOf = (one: Dict): string =>
    one.type === "bar" && typeof one.stack === "string" && Array.isArray(one.data) ? one.stack : "";
  const ends = new Map<string, number>();
  const key = (stack: string, index: number, value: number) =>
    `${stack}\u0000${index}\u0000${value > 0}`;
  series.forEach((one, at) => {
    const stack = stackOf(one);
    if (stack === "" || one.spacer === true) return;
    (one.data as unknown[]).forEach((item, index) => {
      const value = amount(item);
      if (value !== 0) ends.set(key(stack, index, value), at);
    });
  });
  if (ends.size === 0) return option;
  const capped = series.map((one, at) => {
    const stack = stackOf(one);
    if (stack === "") return one;
    const data = (one.data as unknown[]).map((item, index) => {
      const value = amount(item);
      if (value === 0 || ends.get(key(stack, index, value)) !== at) return item;
      const radius = value > 0 ? (horizontal ? SIDEWAYS : UP) : horizontal ? BACKWARDS : DOWN;
      const base = isDict(item) ? item : { value: item };
      const style = isDict(base.itemStyle) ? base.itemStyle : {};
      return { ...base, itemStyle: { ...style, borderRadius: radius } };
    });
    return { ...one, data };
  });
  return { ...option, series: capped };
}
