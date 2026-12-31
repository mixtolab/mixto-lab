/**
 * What the layer adds so that an axis reaches what is measured against it (ADR 0336). The library
 * makes an axis as long as its data, so a goal over the largest bar was not seen: each one goes too
 * as a point that is neither painted nor said.
 *
 * It is the only thing the layer draws with a type no series of the option names. That is why it
 * comes from here alone: `modules.ts` reads it to load that type (ADR 0350), without which the
 * library leaves the points out and says nothing.
 */
import type { BarPieces } from "./bar-pieces";
import { UNSPOKEN } from "./declared";
import type { ChartOption } from "./option";

type Dict = Record<string, unknown>;
type Series = ChartOption["series"][number];

const isDict = (value: unknown): value is Dict =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const dict = (value: unknown): Dict => (isDict(value) ? value : {});

const points = (series: Series, data: readonly unknown[]): Dict => ({
  type: "scatter",
  data,
  symbolSize: 0,
  silent: true,
  animation: false,
  tooltip: { show: false },
  [UNSPOKEN]: true,
  ...(series.xAxisIndex === undefined ? {} : { xAxisIndex: series.xAxisIndex }),
  ...(series.yAxisIndex === undefined ? {} : { yAxisIndex: series.yAxisIndex }),
});

/** Each line a person put, at the first category. */
function goalsOf(option: ChartOption, series: Series): Dict[] {
  const [across, up] = [option.xAxis, option.yAxis].map((axis) => [axis].flat().map(dict));
  /** Only an axis of values is as long as its data: a mark on a category is already on it. */
  const ofValues = (axes: Dict[] | undefined, index: unknown) =>
    axes?.[typeof index === "number" ? index : 0]?.type === "value";
  const items = dict(series.markLine).data;
  const [first] = Array.isArray(series.data) ? series.data : [];
  if (first === undefined || !Array.isArray(items)) return [];
  const start = isDict(first) ? first.value : first;
  return items.flatMap((item: unknown) => {
    if (!isDict(item) || item.valueIs !== "entered") return [];
    const lies = item.xAxis !== undefined;
    const goal = lies ? item.xAxis : item.yAxis;
    if (typeof goal !== "number") return [];
    if (!(lies ? ofValues(across, series.xAxisIndex) : ofValues(up, series.yAxisIndex))) return [];
    const other = Array.isArray(start) ? start[lies ? 1 : 0] : 0;
    return [points(series, [lies ? [goal, other] : [other, goal]])];
  });
}

/** What the bars of a series are measured against, each in its category. */
function levelsOf(series: Series): Dict[] {
  const { against } = dict(series.pieces) as BarPieces;
  const data = against?.flatMap((value, at) => (value === null ? [] : [[at, value]])) ?? [];
  return data.length === 0 ? [] : [points(series, data)];
}

/** The series the layer adds to those of the option, none if nothing is measured against them. */
export const addedInView = (option: ChartOption): Dict[] => [
  ...option.series.flatMap((series) => goalsOf(option, series)),
  ...option.series.flatMap(levelsOf),
];
