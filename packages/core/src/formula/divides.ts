/** Qué fórmulas entregan una cifra que sale de una división (`WidgetColumn.divided`, ADR 0261). */
import type { FormulaNode } from "./nodes";

/** Entregan una cifra con los decimales de una división. */
const DIVIDING = new Set(["divide", "average", "change"]);
/**
 * Lo que entregan no arrastra los decimales de lo que leen: se cuenta, se compara o, al redondear,
 * los decimales ya los eligió quien escribió la fórmula.
 */
const OWN_DECIMALS = new Set([
  "round",
  "count",
  "countunique",
  "countrows",
  "equal",
  "not_equal",
  "less",
  "less_or_equal",
  "greater",
  "greater_or_equal",
]);

/**
 * Si la cifra de una fórmula sale de una división: divide, promedia o usa una medida que lo hace, y nada le fija
 * después sus decimales. `measureDivides` responde por las medidas que nombra.
 */
export function formulaDivides(
  node: FormulaNode,
  measureDivides: (name: string) => boolean,
): boolean {
  if (node.kind === "measure") return measureDivides(node.name);
  if (node.kind !== "call" || OWN_DECIMALS.has(node.fn)) return false;
  return DIVIDING.has(node.fn) || node.args.some((arg) => formulaDivides(arg, measureDivides));
}
