# Declare a file whole when more than three of its tests change

Date: 2026-12-31

**What happened.** A pull request had every changed test declared, one line each with its reason, and the
test gate went red: it asked for three files and said that fifteen of the declarations matched nothing.

**Cause.** The gate gathers the tests by file. Up to three are declared one by one; with more, it asks for
one line for the file and does not look at those of each test. The lines had been written by hand from a
list of the tests, not taken from what the gate prints.

**Since then.** The lines are counted by file before writing them, and `CONTRIBUTING.md` says it. It also
says that CI reads the description as it was at the last push: correcting it and running the check again
is not enough.

**Guarded by.** `scripts/compuerta-tests.test.mjs`: a declaration of a whole file covers all its tests, and
one that matches nothing is an error.
