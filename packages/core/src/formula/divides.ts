/**
 * Which formulas deliver a figure that comes out of a division (`WidgetColumn.divided`, ADR 0261).
 */
import type { FormulaColumnNode, FormulaNode } from "./nodes";

/** They deliver a figure with the decimals of a division. */
const DIVIDING = new Set(["divide", "average", "change"]);
/**
 * What they deliver does not carry over the decimals of what they read: it is counted, compared or,
 * when rounding, the decimals were already chosen by whoever wrote the formula.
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
 * Whether a formula's figure comes out of a division: it divides, averages or uses a measure that does, and
 * nothing fixes its decimals afterwards. `measureDivides` answers for the measures it names, and
 * `columnDivides` for the columns: a calculated one may already be a division (ADR 0520).
 */
export function formulaDivides(
  node: FormulaNode,
  measureDivides: (name: string) => boolean,
  columnDivides: (column: FormulaColumnNode) => boolean = () => false,
): boolean {
  if (node.kind === "measure") return measureDivides(node.name);
  if (node.kind === "column") return columnDivides(node);
  if (node.kind !== "call" || OWN_DECIMALS.has(node.fn)) return false;
  return (
    DIVIDING.has(node.fn) ||
    node.args.some((arg) => formulaDivides(arg, measureDivides, columnDivides))
  );
}
