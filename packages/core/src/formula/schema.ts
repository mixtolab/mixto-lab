/**
 * The schema of a saved formula (ADR 0228, point 1). What it accepts is what can be written and read
 * back the same: otherwise, a formula arriving through the API would open in the editor and could not
 * be saved again.
 */
import { z } from "zod";
import { FORMULA_FUNCTIONS, isSignFunction } from "./catalog";
import { formulaNodeSchema } from "./node-schema";
import { FORMULA_MAX_TEXT, type FormulaNode, fitsFormulaLimits, letterCount } from "./nodes";
import { printFormula } from "./print";

/** A sign has its sides and no more: `a + b` has nowhere to write a third one. */
function signsAreWhole(node: FormulaNode): boolean {
  if (node.kind !== "call") return true;
  const fn = FORMULA_FUNCTIONS.get(node.fn);
  if (fn && isSignFunction(fn) && node.args.length !== fn.args.length) return false;
  return node.args.every(signsAreWhole);
}

export const fitsFormulaText = (formula: FormulaNode): boolean =>
  letterCount(printFormula(formula)) <= FORMULA_MAX_TEXT;

/** Why a well-shaped formula could not be written and read back the same, or `null`. */
export function formulaStorageProblem(
  formula: FormulaNode,
): "wrong_arguments" | "too_large" | null {
  if (!signsAreWhole(formula)) return "wrong_arguments";
  return fitsFormulaText(formula) ? null : "too_large";
}

/** The schema of a saved formula, whole, for one that arrives on its own. */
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
