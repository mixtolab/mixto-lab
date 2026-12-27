/** Escribir una fórmula desde su estructura (ADR 0228, punto 1). Leerla es de `text.ts`. */
import { FORMULA_FUNCTIONS, FORMULA_OPERATORS } from "./catalog";
import type { FormulaNode } from "./nodes";

const SIGN_OF = new Map(
  [...FORMULA_OPERATORS].map(([sign, { fn, power }]) => [fn, { sign, power }] as const),
);
const NEGATE_POWER = 5;
const nameText = (name: string) => `[${name.replaceAll("]", "]]")}]`;

/**
 * La fórmula como se escribe. Con paréntesis solo donde hacen falta. Una estructura que el esquema no
 * acepta también se escribe, para mostrarla en un error, pero no se podrá leer.
 */
export function printFormula(node: FormulaNode, inside = 0): string {
  switch (node.kind) {
    case "value":
      if (node.type === "boolean") return node.value ? "TRUE" : "FALSE";
      return node.type === "text" ? `"${node.value.replaceAll('"', '""')}"` : node.value;
    case "column":
      return node.table === undefined
        ? nameText(node.name)
        : `${nameText(node.table)}.${nameText(node.name)}`;
    case "measure":
    case "table":
      return nameText(node.name);
    case "variable":
      return `@${node.name}`;
    case "call": {
      const [first, second, ...more] = node.args;
      if (node.fn === "negate" && first && !second) return `-${printFormula(first, NEGATE_POWER)}`;
      const operator = SIGN_OF.get(node.fn);
      if (operator && first && second && more.length === 0) {
        const { sign, power } = operator;
        // Entre iguales manda el de la izquierda; una comparación no se encadena.
        const left = printFormula(first, power === 1 ? 1 : power - 1);
        const text = `${left} ${sign} ${printFormula(second, power)}`;
        return power <= inside ? `(${text})` : text;
      }
      const name = FORMULA_FUNCTIONS.get(node.fn)?.text ?? node.fn.toUpperCase();
      return `${name}(${node.args.map((arg) => printFormula(arg)).join(", ")})`;
    }
  }
}
