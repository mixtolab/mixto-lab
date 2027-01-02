/**
 * The shape of a saved formula, without the function catalog: the page document uses it, and the
 * browser and the threads that draw charts load that document without computing any formula.
 */
import { z } from "zod";
import { DATASET_COLUMN_NAME_MAX_LENGTH } from "../dataset-limits";
import { FORMULA_MAX_NODES, FORMULA_VARIABLE_PATTERN, type FormulaNode } from "./nodes";

/** Digits of a number written in a formula. */
const MAX_LITERAL_DIGITS = 100;
/** A written number: without sign (the sign is an operation) and without extra leading zeros. */
const INTEGER_TEXT = /^(?:0|[1-9]\d*)$/;
const DECIMAL_TEXT = /^(?:0|[1-9]\d*)\.\d+$/;

const name = z.string().min(1).max(DATASET_COLUMN_NAME_MAX_LENGTH);
const numberText = (pattern: RegExp) =>
  z
    .string()
    .max(MAX_LITERAL_DIGITS + 1)
    .regex(pattern);

/**
 * Only the shape, without the caps: it is what can be frozen inside a saved document. Whoever uses it
 * looks first at `fitsFormulaLimits` and then at `formulaStorageProblem`.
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
      // Its length counts towards that of the written formula.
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
