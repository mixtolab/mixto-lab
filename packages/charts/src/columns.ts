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
  /** The value axis goes in the room of the names, and then the lines do not say theirs there. */
  readonly scale?: boolean | undefined;
}

/** The room over the highest point: its mark and the name of a line fit. */
export const PLOT_TOP = 24;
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

/** Between what a scale writes and the first column. */
const SCALE_AIR = 8;

/** The value axis in the room of the names: its title over it, cut if it does not fit. */
const scaleIn = (axis: Dict, { start, inset }: PlotColumns): Dict => ({
  ...axis,
  nameLocation: "end",
  nameGap: PLOT_TOP / 3,
  nameTextStyle: {
    ...(axis.nameTextStyle as Dict),
    align: "right",
    padding: [0, SCALE_AIR, 0, 0],
  },
  // The lowest mark is at the very bottom of the box: it goes over its line, and not half out.
  axisLabel: { ...(axis.axisLabel as Dict), verticalAlignMinLabel: "bottom" },
  nameTruncate: { maxWidth: Math.max(0, start - inset - SCALE_AIR), ellipsis: "…" },
});

/**
 * Without a scale nobody would know that the plot does not start at zero: next to the first column
 * goes the value at its bottom, and only that one.
 */
function bottomIn(axis: Dict): Dict {
  const label = axis.axisLabel as Dict | undefined;
  const write = label?.formatter;
  return {
    ...axis,
    show: true,
    name: undefined,
    axisLine: { show: false },
    axisTick: { show: false },
    splitLine: { show: false },
    axisLabel: {
      ...label,
      verticalAlignMinLabel: "bottom",
      formatter: (value: number, index: number) => {
        if (index !== 0 || value === 0) return "";
        return typeof write === "function" ? write(value, index) : String(value);
      },
    },
  };
}

/** The option of the library with its plot in columns. */
export function inColumns(option: Dict, columns: PlotColumns, ground: string): Dict {
  const { start, scale = false } = columns;
  const values = option.yAxis as Dict;
  return {
    ...option,
    // What is behind the columns is of whoever writes them: it has to be seen.
    backgroundColor: "transparent",
    [GROUND]: ground,
    grid: {
      left: start,
      right: 0,
      top: PLOT_TOP,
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
    yAxis: scale ? scaleIn(values, columns) : bottomIn(values),
    series: (option.series as readonly unknown[]).map((one) => between(one, ground)),
  };
}
