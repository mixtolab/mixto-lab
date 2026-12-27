/**
 * La forma con que la capa de gráficos escribe los valores de una columna (`valueFormat`, ADR
 * 0164 y 0194). La opción de un gráfico no escribe ningún valor: dice la forma, y la capa escribe
 * con la función única. La forma es la de la columna con lo que la persona eligió encima
 * (`ValueForm`), la misma regla que `writers.value` usa para escribir una cifra en HTML.
 */
import { type FormatOverride, resolveFormat, type ValueFormat } from "@mixto/core/format";
import type { WidgetColumn } from "@mixto/widgets";
import type { ValueForm } from "./choices";
import { ABBREVIATE_FROM } from "./numbers";

/** La forma de una columna con un cambio encima; `null` si la columna no tiene forma (texto). */
export function shapeOf(
  column: WidgetColumn | undefined,
  override: FormatOverride = {},
): ValueFormat | null {
  return column ? resolveFormat(column, override) : null;
}

/**
 * La forma de los valores de una medida en un gráfico. Con `abbreviate: "auto"` se abrevia cuando
 * el mayor valor, en absoluto, llega a un millón: como la cifra de un indicador. Abreviada y sin
 * decimales elegidos, no lleva los de la columna: son los del número entero, no los del millón.
 */
export function chartShape(
  column: WidgetColumn | undefined,
  form: ValueForm,
  largest: number,
): ValueFormat | null {
  const compact =
    form.abbreviate === "always" ||
    (form.abbreviate === "auto" && Math.abs(largest) >= ABBREVIATE_FROM);
  return shapeOf(column, {
    ...(form.format === "auto" ? {} : { kind: form.format }),
    ...(form.decimals === null ? (compact ? { decimals: null } : {}) : { decimals: form.decimals }),
    compact,
  });
}

/** El mayor valor en absoluto de una lista, o 0 si está vacía. */
export function largestOf(values: readonly number[]): number {
  return values.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
}
