/** What the comparison rule routes need besides the service. */
import type { StoredComparisonRule } from "./comparison-rules";
import { getDb } from "./db";

export const getComparisonRuleDeps = () => ({ db: getDb() });

export const comparisonRuleDtoOf = (rule: StoredComparisonRule) => ({
  ...rule,
  updatedAt: rule.updatedAt.toISOString(),
});
