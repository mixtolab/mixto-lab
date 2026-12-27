/**
 * Un formateador de mentira para las pruebas del dibujo: todo lo que escribe va entre marcas y con
 * la forma pedida. Así, una cifra dibujada fuera de las marcas la escribió la librería por su
 * cuenta. Las pruebas del texto exacto usan el formateador de verdad.
 */
import type { Formatter } from "@mixto/core";
import type { ChartValues } from "../value-format";

const format: Formatter = {
  timeZone: "UTC",
  of: (shape) => (value) =>
    value === null || value === undefined
      ? { ok: false, reason: "missing" }
      : { ok: true, text: `‹${shape.kind} ${String(value)}›` },
  dateAxis: () => null,
  relative: () => ({ ok: false, reason: "invalid" }),
  list: (items) => items.join(", "),
};

export const MARKED: ChartValues = {
  format,
  reasonText: (reason) => `‹${reason}›`,
  weekStart: 1,
};

/** Lo que queda de un texto dibujado al quitar lo que escribió el formateador. */
export function withoutMarked(text: string): string {
  return text.replace(/‹[^‹›]*›/g, "");
}
