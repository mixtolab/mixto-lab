# Time a new way of getting a figure against the same figure written by hand

Date: 2027-01-02

**What happened.** A calculated column gave the right figures, and took almost twice what the same calculation takes when it is
written in the query of its table: 6.9 seconds instead of 3.5 for an average over 1.2 million rows. Every test passed.

**Cause.** What a formula gives was looked at again before using it (that it is a number, that a text is compared by its bytes),
although the engine had just worked it out from values it had already looked at. The source copies the whole formula in each
place that names it, so each look worked it out once more, and a formula over another one multiplied it.

**Since then.** A query says which columns it already delivers clean (`CompiledQuery.clean`), and whoever reads them names them
as they are: what groups and filters, the formulas and the models. A new way of getting to a figure is timed beside
the same one written by hand, with a table of a million rows, before calling it finished.

**Guarded by.** `packages/query/src/formula-source.test.ts` and `apps/web/src/server/model-engine.test.ts`, which count how many
times a value is looked at, and `apps/web/src/server/widget-formulas-source.test.ts`, which compares in each source what a formula gives
with what the app gives: with texts that only change in a capital letter, an accent or a space at the end.
