/**
 * El esquema de una fórmula guardada (ADR 0228, punto 1). Lo que acepta es lo que se puede escribir
 * y volver a leer igual: si no, una fórmula llegada por la API se abriría en el editor y no se podría
 * guardar de nuevo.
 */
import { z } from "zod";
import { FORMULA_FUNCTIONS, isSignFunction } from "./catalog";
import { formulaNodeSchema } from "./node-schema";
import { FORMULA_MAX_TEXT, type FormulaNode, fitsFormulaLimits, letterCount } from "./nodes";
import { printFormula } from "./print";

/** Un signo tiene sus lados y ninguno más: `a + b` no tiene dónde escribir un tercero. */
function signsAreWhole(node: FormulaNode): boolean {
  if (node.kind !== "call") return true;
  const fn = FORMULA_FUNCTIONS.get(node.fn);
  if (fn && isSignFunction(fn) && node.args.length !== fn.args.length) return false;
  return node.args.every(signsAreWhole);
}

export const fitsFormulaText = (formula: FormulaNode): boolean =>
  letterCount(printFormula(formula)) <= FORMULA_MAX_TEXT;

/** Por qué una fórmula con buena forma no se podría escribir y volver a leer igual, o `null`. */
export function formulaStorageProblem(
  formula: FormulaNode,
): "wrong_arguments" | "too_large" | null {
  if (!signsAreWhole(formula)) return "wrong_arguments";
  return fitsFormulaText(formula) ? null : "too_large";
}

/** El esquema de una fórmula guardada, entero, para una que llega suelta. */
export const formulaSchema: z.ZodType<FormulaNode> = z
  .unknown()
  .superRefine((value, ctx) => {
    if (!fitsFormulaLimits(value)) {
      ctx.addIssue({ code: "custom", message: "too_large", continue: false });
    }
  })
  .pipe(formulaNodeSchema)
  .superRefine((formula, ctx) => {
    const message = formulaStorageProblem(formula);
    if (message !== null) ctx.addIssue({ code: "custom", message });
  }) as unknown as z.ZodType<FormulaNode>;
