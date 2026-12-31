# Look at the whole query before suggesting the unit of a date, not at its preview

Date: 2026-12-30

**What happened.** The unit of a date was suggested from a preview. A regular preview can hide a gap
later in the dataset, and then the suggestion is wrong.

**Cause.** The suggestion looked only at the first rows.

**Since then.** Suggestions use the whole query, and are kept apart from the saved definition until someone
confirms them (ADR 0335).

**Guarded by.** `apps/web/src/server/query-compare.test.ts`.
