/**
 * A plot that shares its columns with what is written over and under it (ADR 0339): a date, its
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
  /**
   * How it is said where the values begin when it is not at zero, with `{value}` in the place of
   * the value. With zero inside the plot, what is drawn is the line of zero. Without it, neither.
   */
  readonly begins?: string | undefined;
  /** Nothing of the lines goes in the room of the names: they start at the first column. */
  readonly within?: boolean | undefined;
  /** The names of the categories go under the drawing: no table over it says them. */
  readonly categories?: boolean | undefined;
}

/** The room over the highest point: its mark and the name of a line fit. */
export const PLOT_TOP = 24;
/** What it is compared with has its figures under it: it is read, and not only felt. */
const COMPARED_OPACITY = 0.85;

/**
 * Whether a plot has a single line and, in gray, what it is compared with. Its figures are said
 * beside that of the line, so it is read the same as in a plot with columns.
 */
export function comparesOne(series: readonly unknown[]): boolean {
  const all = series as readonly Dict[];
  const own = (one: Dict) =>
    one.compared !== true && one.muted !== true && one.goalLine !== true && one.projected !== true;
  return (
    all.every((one) => one.type === "line") &&
    all.filter(own).length === 1 &&
    all.some((one) => one.compared === true && one.muted === true)
  );
}

/** What is compared, once drawn, as strong as what is read, and behind the line it is under. */
export const readBeside = (one: Dict): Dict => ({
  ...one,
  z: 2,
  lineStyle: { ...(one.lineStyle as Dict), opacity: COMPARED_OPACITY },
});

/**
 * A series between its columns. Its values are written in them: none goes at the end of the line,
 * which has no room kept for it. The point of the column pointed at has the ring of the last one.
 * What it is compared with goes behind, wherever the two lines cross.
 */
function between(series: unknown, ground: string): unknown {
  const { endLabel: _written, labelLayout: _apart, ...given } = series as Dict;
  // What is only said is not seen here either, nor on pointing at its column.
  if ((given.itemStyle as Dict | undefined)?.opacity === 0) return given;
  const ring = { borderColor: ground, borderWidth: chartScale.endPointRing, opacity: 1 };
  const one = {
    ...given,
    emphasis: { ...(given.emphasis as Dict), itemStyle: ring },
  } as Dict;
  // What goes on stems has no line here either.
  const hidden = (one.lineStyle as Dict | undefined)?.opacity === 0;
  if (one[FOLLOWS] !== true || hidden) return one;
  return readBeside(one);
}

/** Between what a scale writes and the first column. */
const SCALE_AIR = 8;

/** The lowest mark is at the very bottom of the box: it goes over its line, and not half out. */
const lowestWhole = (axis: Dict): Dict => ({
  ...(axis.axisLabel as Dict),
  verticalAlignMinLabel: "bottom",
});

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
  axisLabel: lowestWhole(axis),
  nameTruncate: { maxWidth: Math.max(0, start - inset - SCALE_AIR), ellipsis: "…" },
});

/** How much room is left under a line that goes over bars, of what its values take. */
const LIFT = 1.1;

/**
 * The second value axis: that of the lines that go over the bars of the first. Without a scale at
 * its side, a line that does not start at zero goes in the upper half, so that it is not read
 * against the feet of the bars.
 */
const secondIn = (axis: Dict, scale: boolean): Dict => {
  if (scale) {
    const axisLabel = lowestWhole(axis);
    return { ...axis, nameLocation: "end", nameGap: PLOT_TOP / 3, axisLabel };
  }
  if (axis.scale !== true || axis.min !== undefined) return { ...axis, show: false };
  return {
    ...axis,
    show: false,
    min: ({ min, max }: { min: number; max: number }) =>
      min - (max - min || Math.abs(max) || 1) * LIFT,
  };
};

/** The option of the library with its plot in columns. */
export function inColumns(option: Dict, columns: PlotColumns, ground: string): Dict {
  const { start, scale = false, categories = false } = columns;
  const [values = {}, second] = [option.yAxis].flat() as Dict[];
  // Without a scale, where the values begin is said by `level-ends.ts`.
  const own = scale ? scaleIn(values, columns) : { ...values, show: false };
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
      // What is written under the drawing takes its room from it, and never from its columns.
      outerBoundsMode: categories ? "auto" : "none",
    },
    // What a column says is written outside: the library only marks where it is.
    tooltip: undefined,
    xAxis: {
      ...(option.xAxis as Dict),
      show: categories,
      boundaryGap: true,
      axisPointer: { show: true, type: "line", label: { show: false } },
    },
    yAxis: second ? [own, secondIn(second, scale)] : own,
    series: (option.series as readonly unknown[]).map((one) => between(one, ground)),
  };
}
