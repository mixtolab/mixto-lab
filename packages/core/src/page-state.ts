/**
 * What a person remembers of a page (ADR 0178): the last value they chose in each variable marked
 * with `remember`. It goes in `user_page_state`, one row per person and page.
 *
 * It is a saved document (ADR 0005). The schema only says which shapes a value has: whether it
 * works for its variable is decided by `parseVariableValue` against the published page when reading
 * it, because the page may have changed since it was saved. A value that no longer works is
 * ignored.
 */
import { z } from "zod";
import { defineDocument } from "./documents";
import {
  comparisonSchema,
  dateDefaultSchema,
  nameSchema,
  rangeDefaultSchema,
  rangeDefaultV8Schema,
} from "./page-document";

/**
 * A remembered value: the shapes of `PageVariableValue`, with the widest caps of page v1 (a text of
 * 1,000, a list of 100).
 */
const rememberedWith = <Range extends z.ZodType>(range: Range) =>
  z.union([
    z.string().max(1000),
    z.number().min(-1e15).max(1e15),
    z.boolean(),
    z.null(),
    z.array(z.union([z.string().max(200), z.number()])).max(100),
    dateDefaultSchema,
    range,
    comparisonSchema,
  ]);

const pageStateV1Schema = z.strictObject({
  /** Variable name → its last chosen value. `null` is «nothing chosen», and it is remembered. */
  variables: z.record(nameSchema, rememberedWith(rangeDefaultV8Schema)),
});
/** From 2 on, a range may end today (ADR 0469). */
const pageStateV2Schema = z.strictObject({
  variables: z.record(nameSchema, rememberedWith(rangeDefaultSchema)),
});

export const pageStateDocument = defineDocument({
  kind: "page-state",
  versions: { 1: pageStateV1Schema, 2: pageStateV2Schema },
  current: pageStateV2Schema,
  upgrades: {
    // 2 only adds ranges: what was remembered is still the same.
    1: (previous) => previous,
  },
});
export type PageState = z.output<typeof pageStateV2Schema>;
