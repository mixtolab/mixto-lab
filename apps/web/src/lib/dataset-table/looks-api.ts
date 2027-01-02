/**
 * What a row has to say to be looked at (ADR 0392), as the screen sends it and the server reads it.
 */
import { DATASET_QUERY_MAX_LENGTH } from "@mixto/core";
import { z } from "zod";
import { SKETCH_BARS } from "./column-pieces";

/** One per column: more than these do not fit in the line that says them. */
export const LOOKS_MAX = 20;
/** A longer text is not a name that tells some rows from others. */
export const LOOKED_TEXT_MAX = 2000;

// A column may be called as its source wants: whoever reads it is who knows if it is there.
const column = z.string().min(1).max(1000);
const edge = z.union([z.number(), z.string().min(1).max(60)]);

export const rowLook = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("stretch"),
    column,
    type: z.enum(["integer", "decimal", "float", "date", "datetime", "time"]),
    from: edge,
    to: edge.nullable(),
  }),
  z.strictObject({
    kind: z.literal("values"),
    column,
    type: z.enum(["text", "boolean"]),
    values: z.array(z.string().max(LOOKED_TEXT_MAX)).min(1).max(SKETCH_BARS),
  }),
]);
export type RowLookDto = z.output<typeof rowLook>;

export const rowLooks = z.array(rowLook).min(1).max(LOOKS_MAX);

/** An instant or a reading of a clock, by the name of its column. */
export const seenDatetimes = z.record(z.string().min(1).max(1000), z.enum(["instant", "wall"]));

export const keepInput = z.strictObject({
  /** The query as it is written now, saved or not. */
  query: z.string().max(DATASET_QUERY_MAX_LENGTH),
  looks: rowLooks,
});
export type KeepInput = z.input<typeof keepInput>;

/** `null`: it cannot be written so that it says the same, and it is for a person to write. */
export const keptDto = z.strictObject({ query: z.string().nullable() });
export type KeptDto = z.output<typeof keptDto>;
