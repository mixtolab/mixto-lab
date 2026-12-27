/** Lo que necesitan las rutas de reglas de comparación además del servicio. */
import type { StoredComparisonRule } from "./comparison-rules";
import { getDb } from "./db";

export const getComparisonRuleDeps = () => ({ db: getDb() });

export const comparisonRuleDtoOf = (rule: StoredComparisonRule) => ({
  ...rule,
  updatedAt: rule.updatedAt.toISOString(),
});
