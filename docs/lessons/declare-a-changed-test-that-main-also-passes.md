# Declare a changed test that also passes with the code of main, before opening the pull request

Date: 2026-12-31

**What happened.** A case left a test for one of its own. The description declared that the test of `main`
fails with the new code, and the gate went red all the same.

**Cause.** The gate looks both ways. The test of `main` failed with the new code, and besides, what was left
of the test passed with the code of `main`: it proves nothing of the change, and that is declared apart
(`igual-con-main`). Running it here had said "1 failed, 4 passed", and only the one that failed was
looked at.

**Since then.** Before opening it, the tests that change are run with the code of `main`, and each one that
passes there and was touched is declared or left as it was. The description is read when something is
pushed: correcting its text alone does not run the gate again.

**It happened again** the same day with new tests, that asked that the case with no mix of languages stay
as it was. They had been seen passing with the code of `main`, and were not declared: a new test that
passes there is declared too.

**Guarded by.** `scripts/compuerta-k1.test.mjs`, that finds the tests that `main` also passes.
