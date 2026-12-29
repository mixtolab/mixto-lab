/**
 * Which formulas a widget uses, so that whoever looks at it can read them (ADR 0274, point 5). It is built
 * after calculating: a formula that names a column hidden for whoever looks fails before, and its text
 * does not come out.
 */
import { printFormula } from "@mixto/core/formula";
import type { ShapeRequest } from "@mixto/query";
import type { WidgetFormula } from "@/lib/viewer/protocol";

/**
 * The formulas of the shapes of a widget, without repeating, in the order in which the page declares
 * them.
 */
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
