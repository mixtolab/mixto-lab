/**
 * How the figure of a formula is shown: the same in a measure of a model and in one of a page. It
 * goes apart because each of those two documents imports the other's pieces.
 */
import { z } from "zod";
import { DATASET_COLUMN_MAX_DECIMALS } from "./format";

export const DATA_MODEL_UNIT_MAX_LENGTH = 16;

export const measureDecimals = z.number().int().min(0).max(DATASET_COLUMN_MAX_DECIMALS).optional();
export const measureUnit = z.string().min(1).max(DATA_MODEL_UNIT_MAX_LENGTH).optional();

/**
 * Currency and unit come out of the formula; `unit` names what the formula has no name for (`kg` per
 * box).
 */
export const formulaFormatSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("number"), decimals: measureDecimals, unit: measureUnit }),
  z.strictObject({ kind: z.literal("percent"), decimals: measureDecimals }),
  z.strictObject({ kind: z.literal("currency"), decimals: measureDecimals }),
]);
export type FormulaFormat = z.output<typeof formulaFormatSchema>;
