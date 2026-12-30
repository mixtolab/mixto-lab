# 0327. A short check before pushing

- State: accepted
- Date: 2026-12-30
- Changes: 0119 (the gate can also be run short, before pushing; what CI judges does not change)

## Context

Of the pull request runs of 27 to 30 December that went red, most fell on the test gate, and more than
half of those only lacked declarations or had some left over. Whoever builds learns it on GitHub. The
gate can be run on a developer's machine, but it runs every test of the repository (P) before it says
a word, and it asks for all eight services.

The declarations do not come from that run. They come from main's tests where the pull request changes a
test, a helper or a vitest setup (A), from the lists of tests, from the new or changed tests against
main (C) and under load, and from the text of the diff.

## Decision

`--short` runs the gate with a smaller P: the same script from main's copy, the same rules and the same
lines to paste.

- P runs the test files the pull request adds or changes, and whole a package that is new or has a new
  vitest setup. Every other `node:test` of `scripts/` and `deploy/` runs too, except the gate's own
  unless the gate changes: they are guards that read the repository without importing what changes.
- What disappears is seen by listing the tests, without running them.
- A, C, the load, the leftovers, the lint and the text rules are the whole ones.
- It asks only for the services that the tests it runs use. Every service stays demanded, and one that
  does not answer loses its variables: a suite that needs it fails and says so, and none is skipped.
- Its result never reads `GATE RESULT`. It ends by saying what it did not look at.

## Why P does not take the dependent packages

A test of main can also fail in a package that depends on what changed. Choosing those tests by what
they import (`vitest related`) picks almost all of them, because nearly everything imports the core
package: for one pull request that changed it, 234 of the 270 test files of the web app. And in the 22
red gate runs of those days that had a summary, five had a failure in P: four were guards that read the
repository without importing anything that changed (three of them `node:test` ones, which the short
check runs) and one was a test that fails now and then. None was a dependent's test that imports the
change. CI runs all of them in `Suite`.

## What stays open

- A main test that the pull request leaves alone and breaks shows up in CI, not here.
- A guard written as a vitest test that reads files of the repository is not run here.
- Which services a test uses is read from its text and its helpers. A use it does not see ends as a
  failure that names the missing variable, and the check says the service is missing.
- A change to a helper of a much used package still makes A run main's tests of every package that
  depends on it: it is what CI asks to declare from.
