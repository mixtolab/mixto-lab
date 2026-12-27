/** La forma de lo que entra y sale de las rutas de reglas de comparación (ADR 0162). */
import { comparisonRuleV1Schema } from "@mixto/core";
import { z } from "zod";

const alignment = comparisonRuleV1Schema.shape.alignment;

export const newComparisonRuleInput = z.strictObject({
  name: z.string().max(100),
  alignment,
});

export const comparisonRuleChangeInput = z.strictObject({
  alignment,
  /** La revisión que vio quien cambia. Si ya hay una más nueva, se rechaza. */
  baseRevision: z.number().int().min(1),
});

export const comparisonRuleDto = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  alignment,
  revision: z.number().int(),
  updatedAt: z.iso.datetime(),
});
