/**
 * Which rows of a long table are painted. The result table only draws those in view (plus a few of
 * margin), so that a thousand rows weigh no more than twenty.
 */
export interface RowWindow {
  /** First row that is painted. */
  start: number;
  /** One after the last that is painted. */
  end: number;
  /** Height taken by the rows above that are not painted. */
  offsetTop: number;
  /** Height of the whole table. */
  totalHeight: number;
}

export function rowWindow(input: {
  scrollTop: number;
  viewportHeight: number;
  rowHeight: number;
  total: number;
  overscan?: number;
}): RowWindow {
  const overscan = input.overscan ?? 8;
  const rowHeight = Math.max(1, input.rowHeight);
  const total = Math.max(0, input.total);
  const first = Math.floor(Math.max(0, input.scrollTop) / rowHeight);
  const visible = Math.ceil(Math.max(0, input.viewportHeight) / rowHeight);
  const start = Math.min(total, Math.max(0, first - overscan));
  const end = Math.min(total, first + visible + overscan);
  return {
    start,
    end: Math.max(start, end),
    offsetTop: start * rowHeight,
    totalHeight: total * rowHeight,
  };
}
