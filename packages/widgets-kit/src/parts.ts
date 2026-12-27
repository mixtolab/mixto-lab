/**
 * Las partes de un gráfico de composición o de relación (ADR 0193): leer la columna de una ranura,
 * agrupar por el valor de una dimensión, quedarse con lo que se puede dibujar y juntar lo que pasa
 * de un tope. Aquí no se escribe ningún valor: eso es de `numbers.ts`.
 */
import type { WidgetColumn, WidgetResult } from "@mixto/widgets";
import { slotIndex, toNumber } from "./numbers";

export interface SlotColumn {
  /** El lugar de la columna en cada fila, o -1 si la ranura no trae ese campo. */
  readonly index: number;
  readonly column: WidgetColumn | undefined;
}

/** La columna que ocupa un campo de una ranura. */
export function slotColumn(result: WidgetResult, slot: string, position = 0): SlotColumn {
  const index = slotIndex(result, slot, position);
  return { index, column: result.columns[index] };
}

/** Cuántos campos trae una ranura. */
export function slotSize(result: WidgetResult, slot: string): number {
  return result.slots[slot]?.length ?? 0;
}

/** El valor de una fila en una columna; `undefined` si la ranura no está. */
export function cell(row: readonly unknown[], at: SlotColumn): unknown {
  return at.index < 0 ? undefined : row[at.index];
}

/** Un número mayor que cero, o `null`: lo único que tiene tamaño en una composición. */
export function positive(value: unknown): number | null {
  const number = toNumber(value);
  return number !== null && number > 0 ? number : null;
}

/**
 * La llave de un valor de dimensión para agrupar: dos valores son la misma parte solo si son del
 * mismo tipo y se escriben igual (`1` y `"1"` no lo son; `null` es una parte propia).
 */
export function partKey(value: unknown): string {
  return value === null || value === undefined ? "null" : `${typeof value}:${String(value)}`;
}

export interface Capped<T> {
  /** Lo que se dibuja tal cual, en el orden en que llegó. */
  readonly kept: readonly T[];
  /** Lo que pasó del tope: quien dibuja lo junta en una sola parte («Otros») o lo cuenta. */
  readonly over: readonly T[];
}

/**
 * Deja a lo más `limit` partes a la vista. Si hay más, se quedan las primeras `limit - 1` y el
 * resto va en `over`, para juntarse en una: así nunca se dibujan más de `limit`. Con `limit`
 * menor que 1 no queda ninguna. `merged` dice que la parte que junta ya existe (el «resto» del
 * motor de forma) y ocupa su lugar aunque nada pase del tope.
 */
export function capParts<T>(parts: readonly T[], limit: number, merged = false): Capped<T> {
  const room = Math.max(0, Math.floor(limit));
  if (!merged && parts.length <= room) return { kept: parts, over: [] };
  const keep = Math.max(0, room - 1);
  return { kept: parts.slice(0, keep), over: parts.slice(keep) };
}

/** Un entero de una opción dentro de sus límites, o el de fábrica. */
export function intOf(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback;
}

/**
 * Un texto corto de una opción, como llegó, o `null`. Un texto vacío o de puro espacio es un texto:
 * quien lo dibuja pregunta con `written` si dice algo.
 */
export function textOf(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length <= max ? value : null;
}

/** El texto si dice algo, o `null`. */
export function written(text: string | null): string | null {
  return text !== null && text.trim().length > 0 ? text : null;
}

/** Un número finito de una opción, o `null`. */
export function numberOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
