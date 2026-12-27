/**
 * El esquema de una fórmula guardada (ADR 0228, punto 1). Lo que acepta es lo que se puede escribir
 * y volver a leer igual: si no, una fórmula llegada por la API se abriría en el editor y no se podría
 * guardar de nuevo.
 */
import { z } from "zod";
import { DATASET_COLUMN_NAME_MAX_LENGTH } from "../datasets";
import { FORMULA_FUNCTIONS, isSignFunction } from "./catalog";
import {
  FORMULA_MAX_NODES,
  FORMULA_MAX_TEXT,
  FORMULA_VARIABLE_PATTERN,
  type FormulaNode,
  fitsFormulaLimits,
  letterCount,
} from "./nodes";
import { printFormula } from "./print";

/** Dígitos de un número escrito en una fórmula. */
const MAX_LITERAL_DIGITS = 100;
/** Un número escrito: sin signo (el signo es una operación) y sin ceros de más adelante. */
const INTEGER_TEXT = /^(?:0|[1-9]\d*)$/;
const DECIMAL_TEXT = /^(?:0|[1-9]\d*)\.\d+$/;

const name = z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH);
const numberText = (pattern: RegExp) =>
  z
    .string()
    .max(MAX_LITERAL_DIGITS + 1)
    .regex(pattern);

/**
 * Solo la forma, sin los topes: es lo que se puede congelar dentro de un documento guardado. Quien la
 * usa mira antes `fitsFormulaLimits` y después `formulaStorageProblem`.
 */
export const formulaNodeSchema: z.ZodType<FormulaNode> = z.lazy(() =>
  z.union([
    z.strictObject({
      kind: z.literal("value"),
      type: z.literal("integer"),
      value: numberText(INTEGER_TEXT),
    }),
    z.strictObject({
      kind: z.literal("value"),
      type: z.literal("decimal"),
      value: numberText(DECIMAL_TEXT),
    }),
    z.strictObject({
      kind: z.literal("value"),
      type: z.literal("text"),
      // Su largo entra en el de la fórmula escrita.
      value: z.string(),
    }),
    z.strictObject({ kind: z.literal("value"), type: z.literal("boolean"), value: z.boolean() }),
    z.strictObject({ kind: z.literal("column"), table: name.optional(), name }),
    z.strictObject({ kind: z.literal("measure"), name }),
    z.strictObject({ kind: z.literal("table"), name }),
    z.strictObject({
      kind: z.literal("variable"),
      name: z.string().regex(FORMULA_VARIABLE_PATTERN),
    }),
    z.strictObject({
      kind: z.literal("call"),
      fn: z.string().regex(/^[a-z][a-z_]{0,39}$/),
      args: z.array(formulaNodeSchema).max(FORMULA_MAX_NODES),
    }),
  ]),
);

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
