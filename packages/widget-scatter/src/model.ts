/**
 * Lo que la dispersión dibuja, leído del resultado: un punto por fila que trae sus dos medidas.
 * Una fila sin alguna de las dos no se dibuja y se cuenta en `skipped`. Pasado el tope de puntos,
 * los que siguen no se dibujan (un punto no se puede juntar con otro) y se cuentan en `hidden`.
 * Las líneas que parten cada eje salen de los puntos dibujados (promedio o mediana) o de un valor
 * escrito a mano; con las dos hay cuadrantes, y un punto sobre una línea cuenta del lado de
 * arriba o de la derecha.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { toNumber } from "@mixto/widgets-kit/numbers";
import { capParts, cell, partKey, slotColumn } from "@mixto/widgets-kit/parts";
import type { Line, Quadrant } from "./options";

export interface Point {
  readonly x: number;
  readonly y: number;
  /** El valor de la ranura `label`; sin la ranura, `undefined`. */
  readonly label: unknown;
  /** La fila de `main.rows` que lo dibuja (ADR 0205). */
  readonly row: number;
}

export interface PointGroup {
  /** El valor de la ranura `group`. Sin la ranura hay un solo grupo, sin nombre. */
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
  /** Cuántos puntos se dibujan. */
  readonly drawn: number;
  /** Dónde corta cada eje, o `null` si ese eje no tiene línea. */
  readonly xLine: number | null;
  readonly yLine: number | null;
  /**
   * Si la línea de cada eje la puso la persona (un valor a mano) en vez de salir de una cuenta
   * (el promedio o la mediana): el gráfico la escribe como la persona la puso (ADR 0194).
   */
  readonly enteredLines: { readonly x: boolean; readonly y: boolean };
  /** Cuántos puntos caen en cada cuadrante; `null` sin las dos líneas. */
  readonly counts: Readonly<Record<Quadrant, number>> | null;
  /** Filas sin alguna de sus dos medidas. */
  readonly skipped: number;
  /** Puntos que pasaron del tope y no se dibujan. */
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

/** Dónde corta un eje. Sin puntos, el promedio y la mediana no existen. */
export function lineAt(values: readonly number[], { line, value }: LineChoice): number | null {
  if (line === "none") return null;
  if (line === "value") return value;
  if (values.length === 0) return null;
  if (line === "median") return median([...values].sort((a, b) => a - b));
  return values.reduce((sum, one) => sum + one, 0) / values.length;
}

/** El cuadrante de un punto: sobre una línea cuenta arriba o a la derecha. */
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
