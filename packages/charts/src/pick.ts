/**
 * The click on a point (ADR 0205): what cross selection from a chart needs (ADR 0195, point 6),
 * said in the terms of the option the widget built and not in those of the library.
 *
 * - A point can be picked if the option declared its row: `row`, on the data item
 *   (`{ value, row }`, also on a node or a flow). It is the index of a row of `data.main.rows`,
 *   which is what the widget emits as `row` (ADR 0195, point 1). A point without a row is not
 *   picked.
 * - **A click on a point** delivers its row and the place of its series in `option.series`.
 * - **A click on a chart with an axis tooltip** (`tooltip.trigger: "axis"`) that does not fall on a
 *   point picks what the tooltip is showing: the category under the cursor, which the library
 *   already placed on moving it (on the phone, on touching). It delivers the row shared by the
 *   points of the tooltip that have one, and no series (`series: null`): the whole category was
 *   picked. If those points bring different rows (one row per category and series), the category is
 *   not a row and nothing is picked.
 *
 * The widget does not see the library: it receives a `ChartPick`.
 */
import type { init } from "./lib";
import type { ChartOption } from "./option";
import { pointedAt } from "./point";

/** What the click on a point delivers. */
export interface ChartPick {
  /** The row the option declared on the point (`row`): an index of `data.main.rows`. */
  readonly row: number;
  /**
   * The place of the point's series in `option.series`. `null` when a whole category was picked, in
   * a chart with an axis tooltip.
   */
  readonly series: number | null;
}

type Chart = ReturnType<typeof init>;

/** A declared row: an integer from zero. */
export function isRow(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function rowOf(item: unknown): number | null {
  if (item === null || typeof item !== "object" || Array.isArray(item)) return null;
  const row = (item as { row?: unknown }).row;
  return isRow(row) ? row : null;
}

interface TipPoint {
  seriesIndex?: unknown;
  dataIndex?: unknown;
}

/**
 * The points an axis tooltip shows. It is the shape with which the library (echarts 6.1.0) tells
 * that it opened the tooltip of a category: `dataByCoordSys[].dataByAxis[].seriesDataIndices[]`. If
 * a new version changes it, `pick.test.ts` goes red («elige la categoría bajo el cursor»).
 */
function tipPoints(event: unknown): TipPoint[] {
  const systems = (event as { dataByCoordSys?: unknown }).dataByCoordSys;
  if (!Array.isArray(systems)) return [];
  return systems.flatMap((system: { dataByAxis?: unknown }) =>
    Array.isArray(system?.dataByAxis)
      ? system.dataByAxis.flatMap((axis: { seriesDataIndices?: unknown }) =>
          Array.isArray(axis?.seriesDataIndices) ? (axis.seriesDataIndices as TipPoint[]) : [],
        )
      : [],
  );
}

/** What the library says of a click, from its public interface. */
export interface ClickParams {
  readonly componentType?: unknown;
  readonly seriesIndex?: unknown;
  readonly data?: unknown;
}

/**
 * The point of a click the library handled. `undefined` if it did not fall on a series (a mark, an
 * axis, the legend); `null` if it fell on a point without a row, which does not pick its category
 * either.
 */
export function pointPick(params: ClickParams): ChartPick | null | undefined {
  if (params.componentType !== "series" || typeof params.seriesIndex !== "number") return undefined;
  const row = rowOf(params.data);
  return row === null ? null : { row, series: params.seriesIndex };
}

/**
 * Listens to the clicks of `chart` and delivers each picked point to `onPick`. It is called once,
 * on building the chart: the listeners still hold when the option or the theme changes. `option` is
 * the option being drawn: an axis tooltip names each point by its place in the series, and the data
 * is read from there, as the widget wrote it.
 */
export function listenPicks(
  chart: Chart,
  option: () => ChartOption,
  onPick: (pick: ChartPick) => void,
): void {
  const raw = (series: number, index: number): unknown => {
    const data = option().series[series]?.data;
    return Array.isArray(data) ? data[index] : undefined;
  };

  /** The category the axis tooltip shows now, or nothing if it is closed or not by axis. */
  let shown: TipPoint[] = [];
  /** The category the last click picked, while it is not known whether it fell on a point. */
  let category: number | null = null;

  chart.on("showTip", (event: unknown) => {
    shown = tipPoints(event);
  });
  chart.on("hideTip", () => {
    if (option().columns === undefined) shown = [];
  });
  // A plot with columns has no tooltip of the library (`columns.ts`): its pointer says the column.
  chart.on("updateAxisPointer", (event: unknown) => {
    if (option().columns === undefined) return;
    const dataIndex = pointedAt(event);
    shown =
      dataIndex === null
        ? []
        : option().series.map((_, seriesIndex) => ({ seriesIndex, dataIndex }));
  });

  // The surface tells of the click before the library says whether it fell on a point: the category
  // is left waiting until the click ends, and a point replaces it.
  chart.getZr().on("click", () => {
    category = shownRow();
    if (category === null) return;
    queueMicrotask(() => {
      if (category !== null && !chart.isDisposed()) onPick({ row: category, series: null });
      category = null;
    });
  });

  chart.on("click", (params: ClickParams) => {
    const pick = pointPick(params);
    if (pick === undefined) return;
    category = null;
    if (pick) onPick(pick);
  });

  /**
   * The row of the category the tooltip shows: the one shared by the points that have one. With
   * different rows, or none, `null`.
   */
  function shownRow(): number | null {
    const rows = new Set<number>();
    for (const point of shown) {
      if (typeof point.seriesIndex !== "number" || typeof point.dataIndex !== "number") continue;
      const row = rowOf(raw(point.seriesIndex, point.dataIndex));
      if (row !== null) rows.add(row);
    }
    const [only, ...more] = rows;
    return only !== undefined && more.length === 0 ? only : null;
  }
}
