/** The shape of what goes into and comes out of the comparison rule routes (ADR 0162). */
import { comparisonRuleV1Schema } from "@mixto/core";
import { z } from "zod";

const alignment = comparisonRuleV1Schema.shape.alignment;

export const newComparisonRuleInput = z.strictObject({
  name: z.string().max(100),
  alignment,
});

export const comparisonRuleChangeInput = z.strictObject({
  alignment,
  /** The revision whoever changes saw. If there is already a newer one, it is rejected. */
  baseRevision: z.number().int().min(1),
});

export const comparisonRuleDto = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  alignment,
  revision: z.number().int(),
  updatedAt: z.iso.datetime(),
});
