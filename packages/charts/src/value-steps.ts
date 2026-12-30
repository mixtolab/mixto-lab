/**
 * How many marks an axis of values that lies takes (ADR 0332). When its figures did not fit one
 * beside the other, the library left out the ones in the way: «0, 5, 10, 20» has no order. Here it
 * is asked for fewer steps, until all fit.
 */
import { chartScale } from "@mixto/core";

/** The air between a figure and the next. */
const GAP = 8;

type Dict = Readonly<Record<string, unknown>>;

interface ValueAxis {
  getViewLabels(): readonly { readonly formattedLabel: string; readonly tick: { value: number } }[];
  dataToCoord(value: number): number;
}
/** What is used of the library's model. */
export interface StepModels {
  getComponent(kind: "xAxis", index: number): { axis: ValueAxis } | undefined;
}

function crowded(axis: ValueAxis, widthOf: (text: string) => number): boolean {
  const marks = axis.getViewLabels().map(({ formattedLabel, tick }) => ({
    at: axis.dataToCoord(tick.value),
    half: widthOf(formattedLabel) / 2,
  }));
  return marks.some((mark, index) => {
    const before = marks[index - 1];
    return before !== undefined && before.at + before.half + GAP > mark.at - mark.half;
  });
}

export function valueSteps(
  option: Dict,
  models: () => StepModels,
  add: (steps: Record<string, unknown>) => void,
  widthOf: (text: string) => number,
): void {
  const [given] = [option.xAxis].flat() as (Dict | undefined)[];
  if (given?.type !== "value" || given.show === false || given.splitNumber !== undefined) return;
  // From the start each time: a chart made wider writes again the ones that did not fit.
  for (let steps: number = chartScale.valueTicks; steps > 0; steps -= 1) {
    if (steps < chartScale.valueTicks || asked.has(option)) add({ xAxis: { splitNumber: steps } });
    const axis = models().getComponent("xAxis", 0)?.axis;
    if (!axis || !crowded(axis, widthOf)) return;
    asked.add(option);
  }
}

/** The options that were once drawn with fewer steps than the usual ones. */
const asked = new WeakSet<object>();
