/**
 * Qué fórmulas usa un widget, para que quien lo mira pueda leerlas (ADR 0274, punto 5). Se arma después de
 * calcular: una fórmula que nombra una columna oculta para quien mira falla antes, y su texto no sale.
 */
import { printFormula } from "@mixto/core/formula";
import type { ShapeRequest } from "@mixto/query";
import type { WidgetFormula } from "@/lib/viewer/protocol";

/** Las fórmulas de las formas de un widget, sin repetir, en el orden en que la página las declara. */
export function widgetFormulas(requests: readonly ShapeRequest[]): WidgetFormula[] {
  const found = new Map<string, WidgetFormula>();
  for (const { shape } of requests) {
    for (const entry of shape?.calculated ?? []) {
      if (entry.op !== "formula" || entry.showFormula === false) continue;
      const text = printFormula(entry.formula);
      found.set(JSON.stringify([entry.name, text]), { field: entry.name, text });
    }
  }
  return [...found.values()];
}
