/**
 * What the scatter draws, read from the result: one point per row that brings its two measures. A
 * row without either of the two is not drawn and is counted in `skipped`. Past the cap of points,
 * those that follow are not drawn (a point cannot be gathered with another) and are counted in
 * `hidden`. The lines that split each axis come from the drawn points (average or median) or from a
 * value written by hand; with both there are quadrants, and a point on a line counts on the upper
 * or right side.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { toNumber } from "@mixto/widgets-kit/numbers";
import { capParts, cell, partKey, slotColumn } from "@mixto/widgets-kit/parts";
import type { Line, Quadrant } from "./options";

export interface Point {
  readonly x: number;
  readonly y: number;
  /** The value of the `label` slot; without the slot, `undefined`. */
  readonly label: unknown;
  /** The row of `main.rows` that draws it (ADR 0205). */
  readonly row: number;
}

export interface PointGroup {
  /** The value of the `group` slot. Without the slot there is a single group, without name. */
  readonly name: unknown;
  readonly rest: boolean;
  readonly points: readonly Point[];
}

export interface ScatterModel {
  readonly xColumn: WidgetColumn | undefined;
  readonly yColumn: WidgetColumn | undefined;
  readonly labelColumn: WidgetColumn | undefined;
  readonly groupColumn: WidgetColumn | undefined;
  readonly groups: readonly PointGroup[];
  /** How many points are drawn. */
  readonly drawn: number;
  /** Where each axis cuts, or `null` if that axis has no line. */
  readonly xLine: number | null;
  readonly yLine: number | null;
  /**
   * Whether the line of each axis was set by the person (a value by hand) instead of coming from a
   * calculation (the average or the median): the chart writes it as the person set it (ADR 0194).
   */
  readonly enteredLines: { readonly x: boolean; readonly y: boolean };
  /** How many points fall in each quadrant; `null` without both lines. */
  readonly counts: Readonly<Record<Quadrant, number>> | null;
  /** Rows without either of their two measures. */
  readonly skipped: number;
  /** Points that went past the cap and are not drawn. */
  readonly hidden: number;
}

export interface LineChoice {
  readonly line: Line;
  readonly value: number | null;
}

function median(sorted: readonly number[]): number | null {
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle];
  if (upper === undefined) return null;
  const lower = sorted[middle - 1];
  return sorted.length % 2 === 1 || lower === undefined ? upper : (lower + upper) / 2;
}

/** Where an axis cuts. Without points, the average and the median do not exist. */
export function lineAt(values: readonly number[], { line, value }: LineChoice): number | null {
  if (line === "none") return null;
  if (line === "value") return value;
  if (values.length === 0) return null;
  if (line === "median") return median([...values].sort((a, b) => a - b));
  return values.reduce((sum, one) => sum + one, 0) / values.length;
}

/** The quadrant of a point: on a line it counts above or to the right. */
export function quadrantOf(x: number, y: number, xLine: number, yLine: number): Quadrant {
  if (y >= yLine) return x >= xLine ? "topRight" : "topLeft";
  return x >= xLine ? "bottomRight" : "bottomLeft";
}

export function readScatter(
  main: WidgetResult,
  lines: { readonly x: LineChoice; readonly y: LineChoice },
  maxPoints: number,
  maxGroups: number,
): ScatterModel {
  const x = slotColumn(main, "x");
  const y = slotColumn(main, "y");
  const label = slotColumn(main, "label");
  const group = slotColumn(main, "group");
  const found: {
    group: unknown;
    x: number;
    y: number;
    label: unknown;
    row: number;
  }[] = [];
  let skipped = 0;
  let hidden = 0;
  const room = Math.max(0, Math.floor(maxPoints));
  for (const [index, row] of main.rows.entries()) {
    const atX = toNumber(cell(row, x));
    const atY = toNumber(cell(row, y));
    if (atX === null || atY === null) {
      skipped += 1;
    } else if (found.length >= room) {
      hidden += 1;
    } else {
      found.push({
        group: cell(row, group),
        x: atX,
        y: atY,
        label: cell(row, label),
        row: index,
      });
    }
  }
  const xLine = lineAt(
    found.map((point) => point.x),
    lines.x,
  );
  const yLine = lineAt(
    found.map((point) => point.y),
    lines.y,
  );
  const counts =
    xLine === null || yLine === null
      ? null
      : { topRight: 0, topLeft: 0, bottomLeft: 0, bottomRight: 0 };
  const byGroup = new Map<string, { name: unknown; points: Point[] }>();
  for (const one of found) {
    if (counts && xLine !== null && yLine !== null) {
      counts[quadrantOf(one.x, one.y, xLine, yLine)] += 1;
    }
    const key = partKey(one.group);
    const list = byGroup.get(key) ?? { name: one.group, points: [] };
    byGroup.set(key, list);
    list.points.push({
      x: one.x,
      y: one.y,
      label: one.label,
      row: one.row,
    });
  }
  const capped = capParts([...byGroup.values()], maxGroups);
  const groups: PointGroup[] = capped.kept.map((one) => ({ ...one, rest: false }));
  if (capped.over.length > 0) {
    groups.push({ name: null, rest: true, points: capped.over.flatMap((one) => one.points) });
  }
  return {
    xColumn: x.column,
    yColumn: y.column,
    labelColumn: label.column,
    groupColumn: group.column,
    groups,
    drawn: found.length,
    xLine,
    yLine,
    enteredLines: { x: lines.x.line === "value", y: lines.y.line === "value" },
    counts,
    skipped,
    hidden,
  };
}
