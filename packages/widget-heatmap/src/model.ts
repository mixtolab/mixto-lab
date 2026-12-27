/**
 * Lo que el mapa de calor dibuja, leído del resultado: una celda por fila, en el cruce de su
 * columna y su fila, que salen en el orden en que aparecen. Una fila sin valor numérico deja su
 * celda vacía y se cuenta en `skipped`. Si un cruce llega dos veces vale el primero y los demás se
 * cuentan en `repeated`: una medida que puede ser un promedio no se suma. Pasado el tope de
 * columnas o de filas, las que siguen no se dibujan y se cuentan; una fila que solo cruza columnas
 * ocultas (o al revés) no toma lugar: no queda una fila vacía en el dibujo.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { toNumber } from "@mixto/widgets-kit/numbers";
import { cell, partKey, slotColumn } from "@mixto/widgets-kit/parts";
import type { ScaleFrom } from "./options";

export interface Cell {
  /** El lugar de su columna y de su fila en `xs` y en `ys`. */
  readonly x: number;
  readonly y: number;
  readonly value: number;
  /** La fila de `main.rows` que la dibuja (ADR 0205): la primera que llegó a ese cruce. */
  readonly row: number;
}

export interface HeatmapModel {
  readonly xColumn: WidgetColumn | undefined;
  readonly yColumn: WidgetColumn | undefined;
  readonly valueColumn: WidgetColumn | undefined;
  /** Los valores de cada dimensión, en el orden en que aparecen. */
  readonly xs: readonly unknown[];
  readonly ys: readonly unknown[];
  readonly cells: readonly Cell[];
  /** Los extremos de la escala de color; `null` sin celdas. */
  readonly min: number | null;
  readonly max: number | null;
  /** Filas sin valor numérico. */
  readonly skipped: number;
  /** Filas de un cruce que ya había llegado. */
  readonly repeated: number;
  /** Columnas y filas que pasaron del tope y no se dibujan. */
  readonly hiddenColumns: number;
  readonly hiddenRows: number;
}

/** Un eje: sus valores en orden, el lugar de cada uno y los que no cupieron. */
class Axis {
  readonly list: unknown[] = [];
  private readonly at = new Map<string, number>();
  private readonly cut = new Set<string>();
  constructor(private readonly room: number) {}

  /** El lugar que tiene o tendría este valor; -1 si es nuevo y ya no cabe. No lo suma. */
  peek(value: unknown): number {
    const found = this.at.get(partKey(value));
    if (found !== undefined) return found;
    return this.list.length < this.room ? this.list.length : -1;
  }

  /** Lo suma, si es nuevo, en el lugar que dio `peek`. */
  take(value: unknown): void {
    const key = partKey(value);
    if (this.at.has(key)) return;
    this.at.set(key, this.list.length);
    this.list.push(value);
  }

  /** Lo anota como uno que no cupo. */
  drop(value: unknown): void {
    this.cut.add(partKey(value));
  }

  /** Cuántos no cupieron y no tomaron lugar después. */
  hidden(): number {
    return [...this.cut].filter((key) => !this.at.has(key)).length;
  }
}

export function readHeatmap(
  main: WidgetResult,
  scaleFrom: ScaleFrom,
  maxColumns: number,
  maxRows: number,
): HeatmapModel {
  const x = slotColumn(main, "x");
  const y = slotColumn(main, "y");
  const value = slotColumn(main, "value");
  const columns = new Axis(Math.floor(maxColumns));
  const lines = new Axis(Math.floor(maxRows));
  const taken = new Set<string>();
  const cells: Cell[] = [];
  let skipped = 0;
  let repeated = 0;
  for (const [index, row] of main.rows.entries()) {
    // Una columna o una fila toma lugar solo con una celda que se dibuja en él: si su cruce cae
    // fuera del tope del otro eje, no ocupa un lugar que quedaría vacío.
    const atX = columns.peek(cell(row, x));
    const atY = lines.peek(cell(row, y));
    if (atX < 0) columns.drop(cell(row, x));
    if (atY < 0) lines.drop(cell(row, y));
    if (atX < 0 || atY < 0) continue;
    columns.take(cell(row, x));
    lines.take(cell(row, y));
    const number = toNumber(cell(row, value));
    if (number === null) {
      skipped += 1;
      continue;
    }
    const key = `${atX}:${atY}`;
    if (taken.has(key)) {
      repeated += 1;
      continue;
    }
    taken.add(key);
    cells.push({ x: atX, y: atY, value: number, row: index });
  }
  const values = cells.map((one) => one.value);
  const lowest = values.length === 0 ? null : values.reduce((a, b) => Math.min(a, b));
  const highest = values.length === 0 ? null : values.reduce((a, b) => Math.max(a, b));
  return {
    xColumn: x.column,
    yColumn: y.column,
    valueColumn: value.column,
    xs: columns.list,
    ys: lines.list,
    cells,
    // Desde cero solo si cero queda dentro o debajo: con todo negativo, cero es el tope de arriba.
    min: lowest === null ? null : scaleFrom === "zero" ? Math.min(0, lowest) : lowest,
    max: highest === null ? null : scaleFrom === "zero" ? Math.max(0, highest) : highest,
    skipped,
    repeated,
    hiddenColumns: columns.hidden(),
    hiddenRows: lines.hidden(),
  };
}
