/**
 * Lo que la dona dibuja, leído del resultado: una parte por fila, en el orden en que llega. Solo
 * tiene tamaño lo mayor que cero: una fila sin valor, en cero o negativa no se dibuja y se cuenta
 * en `skipped`, para decirlo. Lo que pasa del tope de partes se junta en una sola, «Otros», junto
 * con la fila de «resto» que ya traiga el motor de forma.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { capParts, cell, positive, slotColumn } from "@mixto/widgets-kit/parts";

export interface Slice {
  /** El valor de la dimensión, como llegó; en la parte que junta a las demás no se usa. */
  readonly name: unknown;
  readonly value: number;
  /** El valor como llegó, si la parte es una sola fila: se escribe sin pasar por `Number`. */
  readonly raw: unknown;
  /** Su parte del total, de 0 a 1. */
  readonly share: number;
  /** Es «Otros»: lo que pasó del tope y el «resto» del motor de forma. */
  readonly rest: boolean;
  /**
   * La fila de `main.rows` que dibuja, si es una sola (ADR 0205): con ella se elige. «Otros» junta
   * varias, o es el «resto» del motor, que no es un valor de la dimensión: no tiene fila.
   */
  readonly row: number | null;
}

export interface DonutModel {
  readonly categoryColumn: WidgetColumn | undefined;
  readonly valueColumn: WidgetColumn | undefined;
  readonly slices: readonly Slice[];
  readonly total: number;
  /** El total como llegó, cuando es una sola fila. */
  readonly rawTotal: unknown;
  /** Filas que no se dibujan: sin valor, en cero o negativas. */
  readonly skipped: number;
}

interface Part {
  readonly name: unknown;
  readonly value: number;
  readonly raw: unknown;
  readonly rest: boolean;
  readonly row: number;
}

export function readDonut(main: WidgetResult, maxSlices: number): DonutModel {
  const category = slotColumn(main, "category");
  const value = slotColumn(main, "value");
  const own: Part[] = [];
  const rest: Part[] = [];
  let skipped = 0;
  main.rows.forEach((row, index) => {
    const raw = cell(row, value);
    const size = positive(raw);
    if (size === null) {
      skipped += 1;
      return;
    }
    const part = {
      name: cell(row, category),
      value: size,
      raw,
      rest: index === main.restRow,
      row: index,
    };
    (part.rest ? rest : own).push(part);
  });
  // El «resto» del motor ocupa un lugar: lo propio se corta un lugar antes.
  const capped = capParts(own, maxSlices, rest.length > 0);
  const merged = [...capped.over, ...rest];
  const total = [...capped.kept, ...merged].reduce((sum, part) => sum + part.value, 0);
  const slices: Slice[] = capped.kept.map((part) => ({
    ...part,
    share: part.value / total,
  }));
  if (merged.length > 0) {
    const value = merged.reduce((sum, part) => sum + part.value, 0);
    slices.push({
      name: null,
      value,
      raw: merged.length === 1 ? merged[0]?.raw : value,
      share: value / total,
      rest: true,
      row: null,
    });
  }
  const only = slices.length === 1 ? slices[0] : undefined;
  return {
    categoryColumn: category.column,
    valueColumn: value.column,
    slices,
    total,
    rawTotal: only ? only.raw : total,
    skipped,
  };
}
