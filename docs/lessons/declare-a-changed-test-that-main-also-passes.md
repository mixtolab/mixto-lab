# Run `pnpm check:against-main` before opening a pull request, and declare what `main` also passes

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

**And once more,** the same day, with new tests, that asked that the case with no mix of languages stay
as it was. They had been seen passing with the code of `main`, and were not declared: a new test that
passes there is declared too.

**Why it kept getting through.** Nothing said it before opening the pull request: the gate could not run
that part alone, and doing it by hand is several steps that are easy to do the wrong way round. Each time, the
whole round of the CI ran again.

**Since then.** Before opening it, and before pushing changes to tests: commit and run
`pnpm check:against-main`, with `--body <file>` for what the description declares. It runs the new or changed
test files with the code of the base, on a temporary tree, with the rules of the gate, and says each one that
passes with its line to paste. Each is looked at first as a test that proves nothing: it is made to ask for
what is new. Only one that is there to keep what `main` already did is declared. The description is read when
something is pushed: correcting its text alone does not run the gate again. The same command runs the other
way round too, [the tests of `main` with the new code](declare-a-removed-test-also-as-a-change-of-behaviour.md).

**Guarded by.** `scripts/check-against-main.test.mjs`, that fails if the command stops saying it, and
`scripts/compuerta-k1.test.mjs`, in the CI. The command still has to be run by whoever opens the pull request:
nothing runs it by itself.
