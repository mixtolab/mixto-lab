/**
 * Where the value axis starts and what is filled under the lines (ADR 0339). A fill says how much
 * there is, so on its own it only goes over a zero, and under a single line: several fills over each
 * other are a color that is of none of them (ADR 0424). And values that barely move, over a zero, are a
 * flat line on top of an empty plot: then the axis stays close to them. If nothing moves, there is
 * nothing to see from close, and what is left to say is how much there is.
 */
import type { WidgetResult } from "@mixto/widgets";
import { comparedValue, slotIndex, toNumber } from "@mixto/widgets-kit/numbers";
import type { SeriesPlan } from "@mixto/widgets-kit/series";
import type { LineOptions } from "./options";

/** What moves takes less than this share of the way to zero: from zero it would not be seen. */
const FLAT_SHARE = 0.25;

/** Everything the lines of the plan draw. */
function valuesOf(main: WidgetResult, { series }: SeriesPlan): number[] {
  const drawn = series.flatMap(({ slot, position, projection, compared }) => {
    const own = slotIndex(main, slot, position);
    const next = projection === null ? -1 : slotIndex(main, projection, position);
    const field = compared === undefined ? undefined : main.slots[slot]?.[position];
    return main.rows.flatMap((row, index) => [
      row[own],
      row[next],
      field === undefined ? null : comparedValue(main, index, field),
    ]);
  });
  return drawn.map(toNumber).filter((value) => value !== null);
}

/** Whether they are seen well from zero. Without anything that moves there is nothing to get close to. */
export function movesFromZero(values: readonly number[]): boolean {
  let [low, high] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (const value of values) {
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  if (low >= high || (low <= 0 && high >= 0)) return true;
  return high - low >= FLAT_SHARE * Math.max(Math.abs(low), Math.abs(high));
}

/** The plan with the start of its axis and its fill settled, by what is drawn in it. */
export function settled(main: WidgetResult, plan: SeriesPlan, chosen: LineOptions): SeriesPlan {
  // A stack is read by its height, so it keeps its zero.
  const stacked = chosen.area === "stacked";
  const { minimum } = chosen.axes;
  const fromZero =
    stacked ||
    chosen.axisStart === "zero" ||
    (chosen.axisStart === "auto" && movesFromZero(valuesOf(main, plan)));
  const overZero = minimum === null ? fromZero : minimum <= 0;
  const alone = plan.series.filter(({ tone }) => tone === undefined).length < 2;
  const filled = chosen.area === "auto" ? overZero && alone : chosen.area !== "none";
  return {
    ...plan,
    fromZero,
    series: plan.series.map((part) => (part.area === filled ? part : { ...part, area: filled })),
  };
}
