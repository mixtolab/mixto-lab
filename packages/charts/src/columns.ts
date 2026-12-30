/**
 * A plot that shares its columns with what is written over and under it (ADR 0335): a date, its
 * point and its figures go one over another. The chart takes the whole box, without axes or
 * margins: `start` is the room of the names at the left and the rest is split evenly among the
 * categories, as a table with columns of the same width does. The ends of its lines are in
 * `level-ends.ts`.
 */
import { chartScale } from "@mixto/core";
import { FOLLOWS, GROUND } from "./declared";

type Dict = Record<string, unknown>;

export interface PlotColumns {
  /** The room before the first column, in pixels. */
  readonly start: number;
  /** From the edge of the box to the names of the lines, in pixels. */
  readonly inset: number;
}

/** The room over the highest point: its mark and the name of a line fit. */
const TOP = 24;
/** What it is compared with has its figures under it: it is read, and not only felt. */
const COMPARED_OPACITY = 0.85;

/**
 * A series between its columns. Its values are written in them: none goes at the end of the line,
 * which has no room kept for it. The point of the column pointed at has the ring of the last one.
 * What it is compared with goes behind, wherever the two lines cross.
 */
function between(series: unknown, ground: string): unknown {
  const { endLabel: _written, labelLayout: _apart, ...given } = series as Dict;
  const ring = { borderColor: ground, borderWidth: chartScale.endPointRing, opacity: 1 };
  const one = {
    ...given,
    emphasis: { ...(given.emphasis as Dict), itemStyle: ring },
  } as Dict;
  if (one[FOLLOWS] !== true) return one;
  return { ...one, z: 2, lineStyle: { ...(one.lineStyle as Dict), opacity: COMPARED_OPACITY } };
}

/** The option of the library with its plot in columns. */
export function inColumns(option: Dict, { start }: PlotColumns, ground: string): Dict {
  return {
    ...option,
    // What is behind the columns is of whoever writes them: it has to be seen.
    backgroundColor: "transparent",
    [GROUND]: ground,
    grid: {
      left: start,
      right: 0,
      top: TOP,
      // The line at the bottom is seen whole.
      bottom: chartScale.lineWidth / 2,
      outerBoundsMode: "none",
    },
    // What a column says is written outside: the library only marks where it is.
    tooltip: undefined,
    xAxis: {
      ...(option.xAxis as Dict),
      show: false,
      boundaryGap: true,
      axisPointer: { show: true, type: "line", label: { show: false } },
    },
    yAxis: { ...(option.yAxis as Dict), show: false },
    series: (option.series as readonly unknown[]).map((one) => between(one, ground)),
  };
}
