/**
 * La forma de una fórmula guardada, sin el catálogo de funciones: el documento de página la usa, y el
 * navegador y los hilos que dibujan gráficos cargan ese documento sin calcular ninguna fórmula.
 */
import { z } from "zod";
import { DATASET_COLUMN_NAME_MAX_LENGTH } from "../datasets";
import { FORMULA_MAX_NODES, FORMULA_VARIABLE_PATTERN, type FormulaNode } from "./nodes";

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
