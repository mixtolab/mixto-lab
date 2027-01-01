/**
 * What each column of a table brings (ADR 0371), as the server answers it: from where to where it
 * goes, or how many different values it has and which repeat the most. It is said of the rows whoever
 * asks can see, and nothing is said of a column that is kept from them.
 */
import { DATASET_COLUMN_TYPES } from "@mixto/core";
import { z } from "zod";

/** How many of the most repeated values are told. */
export const PROFILE_VALUES = 5;

const value = z.union([z.string(), z.number(), z.boolean()]);
const count = z.number().int().min(0);

const columnProfile = z.strictObject({
  name: z.string(),
  type: z.enum(DATASET_COLUMN_TYPES),
  /** In how many rows it has a value. */
  filled: count,
  distinct: count,
  /** Of what has an order: the lowest and the highest, as the source delivers them. */
  range: z.strictObject({ from: value, to: value }).optional(),
  /** Of names: the most repeated ones, from more to less. Absent if they were not counted. */
  top: z.array(z.strictObject({ value, count })).max(PROFILE_VALUES).optional(),
});
export type ColumnProfile = z.output<typeof columnProfile>;

export const datasetProfileDto = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("ready"),
    rows: count,
    columns: z.array(columnProfile),
    readAt: z.string(),
  }),
  /** Its rows do not fit in one reading: summing it up reads the whole table, and nobody asked yet. */
  z.strictObject({ kind: z.literal("large") }),
]);
export type DatasetProfile = z.output<typeof datasetProfileDto>;

export const datasetProfileInput = z.strictObject({
  /** The person asks for it, even if it costs. Without it, only what costs nothing is read. */
  asked: z.boolean().default(false),
  /** What is kept is not enough: it is worked out again. */
  again: z.boolean().default(false),
  confirmRead: z.strictObject({ bytesRead: z.number().min(0).nullable() }).optional(),
});
export type DatasetProfileInput = z.input<typeof datasetProfileInput>;
