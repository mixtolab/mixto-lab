# Take the unit and the rule of a comparison from what was declared, never from the rows

Date: 2026-12-30

**What happened.** In a period comparison, adding a third observation on the same weekday changed the earlier
daily matches.

**Cause.** The unit was inferred from the rows that came back, so more rows gave another unit.

**Since then.** The declared unit and rule are used throughout the plan, including formulas and source
summaries (ADR 0330).

**Guarded by.** `packages/query/src/compare.test.ts`.
