# Declare a changed test that also passes with the code of main, before opening the pull request

Date: 2026-12-31

**What happened.** A case left a test for one of its own. The description declared that the test of `main`
fails with the new code, and the gate went red all the same.

**Cause.** The gate looks both ways. The test of `main` failed with the new code, and besides, what was left
of the test passed with the code of `main`: it proves nothing of the change, and that is declared apart
(`igual-con-main`). Running it here had said "1 failed, 4 passed", and only the one that failed was
looked at.

**It happened again,** the same day. A test of the options of the ranking gained the new ones, given a wrong
value each, and asked for the whole of the factory options. The code of `main` leaves out an option it does
not know, so it gave the same. What had been run was the tests of `main` with the new code, which is the
other way around.

**Since then.** Before opening it, every test file that is new or changes is run with the code of `main`:
in a clean tree, `git checkout --detach origin/main` and then `git checkout <branch> -- <those files>`. Each
test that passes there and was touched is looked at first as a test that proves nothing: it is made to ask
for what is new. Only one that is there to keep what `main` already did is declared. The description is read
when something is pushed: correcting its text alone does not run the gate again.

**Guarded by.** `scripts/compuerta-k1.test.mjs`, that finds the tests that `main` also passes, in the CI.
Nothing yet says it before opening the pull request: the gate cannot run that part alone.
