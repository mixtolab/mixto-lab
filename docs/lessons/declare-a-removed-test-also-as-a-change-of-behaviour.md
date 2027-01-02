# Declare a removed test also as a change of behaviour, when the one of main fails with the new code

Date: 2026-12-31

**What happened.** A pull request took out a test that asked for the old behaviour, and declared it as
removed (`quita`). The gate went red all the same.

**Cause.** The gate puts the tests of `main` back and runs them against the new code. The removed one
failed there, because what it asked for had changed on purpose. That it is gone and that what it asked
for changed are two things, and each has its line: `quita` and `cambia-conducta`.

**Since then.** Before opening it, the files of tests that change are run as they are on `main` with the
new code: `pnpm check:against-main` does it and says each line to paste (since the last time below). Each
test that fails there is declared with `cambia-conducta`, whether it is still in the pull request or not,
and the ones that are gone also with `quita`.

**Guarded by.** `scripts/check-against-main.test.mjs`: on a fake repo, the command and the gate ask for the
same lines of a change of behaviour, and it fails if the command stops asking. `scripts/compuerta.test.mjs`:
each thing the gate finds asks for its own line, and what is left without one is red.

**It happened again,** the next pull request with a removed file of tests. The panel of a widget passed to
its new version and the file that tried the old one was declared only as removed (`quita-archivo`). A
whole file needs both lines too: `quita-archivo` and `cambia-conducta-archivo`.

**And again,** with a changed test of `scripts/`. In `node:test` the `describe` that holds a test that fails
fails too, and the gate asks for a line for each: `file :: the group` and `file :: the group > the test`.
Running the file of `main` with the new code lists both:
`node --test --test-reporter=tap <file> | grep 'not ok'`.

**And again,** without touching a test. `apps/web/src/verificar-mixto.test.ts` makes one test of each recipe of
`.claude/skills/verify-mixto/features/`, named with its whole text: a recipe that changes is a test of `main`
that disappears. `scripts/check-against-main.mjs` does not look at that, so before opening the pull request the
names are compared in the base and in the branch, listed as the gate does it: a run with a name no test has,
`npx vitest run -t nothing-is-called-this --reporter=json --outputFile=<file>`. `vitest list` is not enough: it
says each repeated test once, with the `%s` of its name unfilled. When they are too many to go one by one, they
are declared by file, with `quita-archivo`.

**And again,** with everything green in `scripts/check-against-main.mjs`. It runs one part of the gate. The
others, which it does not say, found a port and two readings of the clock written in tests, a test of `main`
that reads every file of tests (`audit-coverage.test.ts`) and one of `scripts/` that reads every source
(`walks-affected.test.mjs`). So before pushing, two more things: the tests of `scripts/` that read the whole
repository, and the files of tests of `main` that go through a folder instead of trying one piece. With more than
three findings of the same kind in a file, the gate asks for a single line for the whole file
(`cambia-conducta-archivo`), and one for each test is red.

**And once the test of `main` was right.** The one that tries every control of the table failed with the new code: two controls
of a column drawn as a change no longer did anything without a measure to compare with. The new version of that test had been
given one, so it did not see it, and the line to declare was about to be written. So before declaring, the reason is written
first: if it cannot be said without hiding something, what is wrong is the code. `scripts/check-against-main.mjs` had said
that nothing was left, because it only ran the new tests with the code of `main`.

**So now the command runs the other way round too.** It was done by hand, and doing by hand what nothing asks for is what
kept failing. It runs the tests `main` has in the files the branch changes or removes, and the whole package when the branch
changes what its tests use, against the new code, with the rules of the gate (`scripts/compuerta/cambia-conducta.mjs`, that
the gate uses too). On the commit of the last time it names the four tests of the table, and none on the next one. It still
does not see the tests that disappear, such as that of a recipe that changes, nor the others of the gate: it says so at the
end of each run.

**And once no walk of `main` could even be listed.** The light of the arches moved from the app to a package of its own, and
the walk that looks at it changed only the two lines that import it. The walk of `main` still looked for it in its old place,
so with the new code Playwright listed none, of any file. The command had said that nothing was left: it does not look at the
walks. When what moves is imported by a file of `apps/web/e2e`, the whole folder is declared
(`cambia-conducta-archivo: apps/web/e2e`). That hides no removed walk: the gate counts them apart, on `main` and in the branch.
To see it before, the walk of `main` is put in the branch and listed: `playwright test --list <file>`. Nothing asks for that yet.
