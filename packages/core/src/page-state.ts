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
} from "./page-document";

/**
 * A remembered value: the shapes of `PageVariableValue`, with the widest caps of page v1 (a text of
 * 1,000, a list of 100).
 */
const rememberedValueSchema = z.union([
  z.string().max(1000),
  z.number().min(-1e15).max(1e15),
  z.boolean(),
  z.null(),
  z.array(z.union([z.string().max(200), z.number()])).max(100),
  dateDefaultSchema,
  rangeDefaultSchema,
  comparisonSchema,
]);

const pageStateV1Schema = z.strictObject({
  /** Variable name → its last chosen value. `null` is «nothing chosen», and it is remembered. */
  variables: z.record(nameSchema, rememberedValueSchema),
});

export const pageStateDocument = defineDocument({
  kind: "page-state",
  versions: { 1: pageStateV1Schema },
  current: pageStateV1Schema,
  upgrades: {},
});
export type PageState = z.output<typeof pageStateV1Schema>;
