# 0119. The test gate from main

Phase and task: F1

Date: 2026-11-23. Status: accepted, reviewed. N3, of maintenance, step 2 of the underlying proposal. It
also closes another change (the S3 suites are not skipped silently). It gets its own review: it touches
sensitive paths (`ci.yml`, the gate itself and the tests of `packages/connectors/src/`). Anything marked
as a proposal was not requested.

## What was happening

14 of 14 PRs in the measured series had serious findings, partly due to tests: loosened ones, ones that
did not run, or figures the agent wrote ("N of M fail with main") and nobody could reproduce. Measured
on main (8eaa112) before this decision:

- 30 of 5380 vitest tests had no assertion at all (8 files): 14 type tests only `tsc` examines, 5 that
  iterated an empty list, and 4 that had just arrived with another change.
- 3 tests were always skipped, on GitHub too: the `transaction_timeout` ones, which require Postgres 17
  while the whole environment uses 16.
- A builder ran without `TEST_REDIS_URL` and silently skipped 3 Redis suites (about 130 tests). Without
  S3 a whole file suite and about 12 walkthroughs dropped out.
- Nothing stopped a PR from changing `vitest.config.ts` (excluding files, raising timeouts), deleting or
  renaming a test, adding a skip mark, or changing `biome.json`.

## Decision

**A gate, in `scripts/compuerta/`, run from a copy of main, not from the PR's tree.**
`~/.mixto/compuerta.sh` launches it (its text is `scripts/compuerta/lanzador.sh`): it extracts
`scripts/compuerta` from the main commit with `git archive` and runs it on the PR's tree already merged
with main. If main lacks it, it says "does not run" (that is how the PR introducing it went in); once
main has it, it is mandatory. A PR's changes to the gate apply to the next PR, not to itself. `ci.yml`
takes it from the PR's base commit with `git show`, the same way.

Before running anything it checks: that `MIXTO_TEST_REQUIRE_SERVICES` brings `postgres,redis,s3,pg17`;
that each service answers (Postgres and Postgres 17 by connecting, Redis with `PING`, S3 over HTTP);
that main is an ancestor of the head; and that the tree is committed. Each package runs under a generous
time cap (15 minutes), only a safety net against hangs, reporting "did not finish: possible hang"; hangs
from a down service are prevented by the check above.

It runs with flags set by the script, not the PR's configuration (`--expect.requireAssertions`,
`--allowOnly=false`, `--retry=0`, no `--passWithNoTests`):

1. **P, the PR's tests.** All of them. A test without assertions, skipped, pending or `todo`, by any
   means, is red and **cannot be declared**. So is a failing one. An error not belonging to a test (an
   unhandled rejection, leaving vitest with a nonzero code and all tests green) is red too.
2. **A, main's tests against the PR's code.** In a separate tree, with test-side files (`*.test.*`,
   `testing/`, `conformance/`, `e2e/`, `test-*`, the configurations of vitest, vite and Playwright) **as
   they are in main**: the pattern list lives in the script, so a PR cannot shrink it. It runs what the
   PR touches: test files it changes, deletes or renames; the whole package where it changes the vitest
   configuration (or adds one to a package lacking it); and, if it changes a test helper, that package
   and all dependents (the helper of `@mixto/db/testing` is used by other packages). What the PR adds is
   not rerun: main lacks it. What it leaves identical already ran in P. A does not require assertions (P
   requires them of the PR's tests): a main test predating the gate is not this PR's fault. If a main
   test fails, does not load, has a failing hook or is skipped with the PR's code, the PR must declare
   the behavior change intentional.
3. **No main test disappears.** Main's list comes from pure main (its code, configuration and helpers,
   nothing from the PR; see "Changes from the review") and is compared with what ran in P. It is listed
   using vitest with a name filter nothing matches, which collects every test with its final name and
   runs none (`vitest list` leaves the titles of `it.each` unexpanded), and with
   `playwright test --list`; renames are paired with `git diff -M`. A missing one (deleted, renamed,
   excluded by configuration) must be declared. The scripts' and deployment's `node:test` tests follow
   the same rule; Linux-only ones run in a Linux container when the control runs on another system.
4. **Text, on the diff.** A mark skipping, isolating or deferring a test on an added line of a test file
   is red (not declarable; a helper that skips is caught by the run, which lets no skipped test
   through). A test file with fewer assertions than in main, a new lint or type suppression, or a
   `vitest.config.ts` change other than a connection reservation (a line with a test file path and a
   number) or a comment, must be declared. `biome check` runs main's `biome.json` over the PR's tree.
   _Note of 2026-12-27:_ when searching for those marks, content in an unambiguous "…" or '…' string
   does not count: a title containing «de todo: …» left the gate red with no way to declare it. When in
   doubt the whole line is examined (a file with JSX, a backtick, a comment closer, an unusual line
   ending, a line continuing the previous one, or what follows a `/` or `<`), so text in a template
   literal, regular expression or comment is still red. `codigo.mjs`'s masking is not used: it is not a
   parser, and where wrong it would hide a mark only this rule sees (the gate does not run the
   walkthroughs).
5. **The "N of M" figures.** In a third tree (complete main with only the PR's new or changed tests)
   those tests run and the gate prints how many fail with main's code. Informative: the control computes
   them and the PR quotes rather than writes them. _Note of 2026-11-24:_ since [ADR
0139](0139-not-being-able-to-look-is-not-green.md) (part 2, K1) this step is no longer merely
   informative: a new or changed test that passes on main must be declared, and failure to run or read
   it is red. Figures are still quoted.

**How the PR declares.** In its body, a `compuerta` block with one line per item the gate printed
(`cambia-conducta`, `cambia-conducta-archivo`, `quita`, `quita-archivo`, `afloja`, `supresion`,
`config`), with a reason of at least eight characters. The gate prints ready-to-paste lines: the agent
copies them and writes only the reason, without figures. A declaration matching nothing flagged is an
error (nothing is pre-declared). The body is data, parsed with a fixed expression. Declaring does not
force a separate review: the summary says "DECLARA n" and the reviewer reads the reasons (proposal, the
team, 23-Nov-2026).

**Services (approved proposal).** `MIXTO_TEST_REQUIRE_SERVICES` now includes `postgres`, `redis`, `s3`
and `pg17`. The S3 suites move to `serviceSuite`, the walkthroughs that skipped for lack of S3 to a
helper failing when the run requires S3 (`apps/web/e2e/servicios.ts`), and the 3 `transaction_timeout`
tests to `postgres.transaction-timeout.test.ts`, against a separate Postgres 17 (`TEST_PG17_URL`; a
container in `ci.yml` and in the control; one per thread). So connectors can use them without depending
on the platform, `serviceSuite` and the service rules (`services-env`) move to
`@mixto/connectors/testing/services` (its own subpath: the `testing` index does not import vitest);
`@mixto/platform/testing/services` re-exports them.

**Existing issues are fixed here, with no exception list.** The 26 assertionless tests in 7 files
(another 4, in `query-slots-person.test.ts`, are fixed by another change): those iterating an empty list
are not registered when there is nothing to iterate, and a new test pins down which types those are; the
`client_encoding` ones are not registered for byte-preserving encodings; the shared cache is declared
when registering the suite (`{ shared: true }`) instead of exiting itself; "two instances prepare at
once" now checks the result; and the 14 type tests move to `contract.types.check.ts`, examined only by
`tsc`, since there is nothing to run.

## Measured on this same PR

This PR's gate, run on its own branch (with the other change's fix for the 4 `query-slots-person` tests
in a temporary branch, not yet in main): P 5449 tests, 0 failures, 0 without assertions, 0 skipped; A
4258 main tests in 12 packages; 41 disappear (all declared, 24 declarations in total, with reasons); 251
s for the whole gate, on top of the control's ~7 min (+60%: P and A each run nearly what `Pruebas`
does). One of four runs on the branch had two 5 s timeouts on a loaded machine, in tests the PR does not
touch. If time matters, run P can replace the control's `Pruebas` step (−2 min), at the cost of
`Pruebas` no longer checking that turbo passes the variables through, the ADR 0107 bug; not done in this
PR.

On the three benchmark cases, already reviewed (other changes as merged into main): the gate asked to
declare 2 tests disappearing in one change and one main test skipped in others, nothing of its own. **It
did not flag what another change loosened in `query-slots`**: it changed margins, not assertion counts.
Only review or mutation testing catches that.

## What is assumed, and what happens if it fails

- **That the list of test-side patterns is complete.** A test helper outside
  those patterns (a loose `foo-helpers.ts`) is not restored from main, and a PR could weaken it. The
  review and the list growing mitigate it; the cost is a weaker test, never lost data.
- **A PR editing `ci.yml`.** A PR can remove the gate step from its own `ci.yml`. The script cannot
  prevent it: `.github/workflows/` becomes a sensitive path (own review) and, while Actions is off, the
  authority is the local control, outside the repo. If Actions returns, the step must be a required
  GitHub check.
- **Deliberately deceptive tests.** Swapping a precise assertion for an empty one with the same number
  of `expect`s, or a test deciding whether to run based on the environment, escapes this gate; review
  catches it and, later, mutation testing (step 3).
- **A flaky main test failing in A** counts as a behavior change and must be declared; there are no
  retries (`--retry=0`), since hiding flakiness is what one wants to avoid. Fix the test.

## Out of scope (goes to the PR's "What remains open")

- Counting assertions in `node:test` and Playwright: they have no "require assertions". Skipping is
  blocked by the text rule, required services and, for `node:test`, reading the TAP.
- Rerunning in A the Playwright walkthroughs the PR changes or deletes: it needs building the app, fixed
  ports and the turn. Today they are listed and compared; skipping a walkthrough is blocked by the text
  rule.
- Mutation testing as a gate (step 3 of the proposal): undecided.

## For the tasks that follow

- **A new test** has at least one assertion and no skip mark. It does not request its own retries, does
  not run concurrently with others (`.concurrent`) and does not change the running vitest configuration.
  A configuration with `test.projects` must set `expect.requireAssertions: true`, `retry: 0` and
  `allowOnly: false` in each project: the gate's flags do not reach projects, and without that it is
  red. A test needing a real service uses `serviceSuite` (vitest) or `exigirS3` / `checkService`
  (walkthroughs); the service is added to `KNOWN_TEST_SERVICES` and to `SERVICIOS` of
  `scripts/compuerta/servicios.mjs`.
- **A new test helper** goes in a `testing/`, `conformance/` or `e2e/` folder or is named `test-*`;
  otherwise the gate does not treat it as test-side.
- **Before opening the PR**, the builder runs `~/.mixto/compuerta.sh . origin/main` and pastes the
  printed declarations into the body.
- **Changing the gate** goes through its own review and applies from the next PR. Each rule has its test
  in `scripts/compuerta.test.mjs`; a new rule brings its own.
- It will be measured again after the first 6 PRs built with the gate: serious findings per class and
  per PR, and review rounds (the internal log).

## Changes from the review

Own review (Fable 5.2, high effort, 2026-11-23). The review tried to evade the gate with fake repos and
the real PR. The following used to pass green and no longer does. Points 1 to 6 each have a test in
`scripts/compuerta.test.mjs` that fails with the gate as it arrived at review. For point 7, waiting, the
cap and signal interruption are tested; the container was checked by hand both ways (the old one leaves
it running, this one removes it), and the `gh` cap and the `sequence.concurrent` configuration rule have
no test.

1. **Main's test list came from a tree with the PR's code.** Changing something outside the test side
   was enough to drop a main test from both lists at once, unnoticed: shrinking the code data an
   `it.each` iterates, or adding a `vite.config.ts` with `exclude`. Now the list comes from **pure
   main** (tree C before layering the PR's tests), without another install. Listing requires no service
   (`MIXTO_TEST_REQUIRE_SERVICES` applies to running): main can list even when it does not yet know a
   name the PR introduces. A main test failing to load on main itself is red.
2. **Declaring the walkthroughs folder disabled their comparison.** If main's walkthroughs could not be
   listed with the PR's code, one line (`cambia-conducta-archivo: apps/web/e2e`) left the whole list
   uncompared, and a deleted walkthrough passed. This PR itself declared that line. Now the comparison
   uses the pure-main list, independent of that declaration. The walkthroughs' promise had no test; now
   it does, with real Playwright.
3. **`vite.config.*` is vitest configuration.** Vitest loads it when a package has no `vitest.config.*`
   (5 packages, including `connectors`, `query` and `core`). It was neither seen as a configuration
   change nor restored from main in A.
4. **Flags did not reach projects.** With `test.projects`, vitest does not apply
   `--expect.requireAssertions`, `--retry` or `--allowOnly` to them: an assertionless test passed P
   merely by declaring the configuration change. And a test can request its own retries
   (`{ retry: 3 }`), which override the flag. The gate adds its own reporter (`reportero.mjs`, loaded by
   vitest from main's copy): it inspects each project's **resolved** configuration and every test that
   passed after retrying. Both are red and cannot be declared. If the reporter produces nothing, the run
   is not accepted.
5. **Text rules.** A line starting with a closed block comment followed by code (`/* */ it.skip(`) was
   treated as a comment; in a walkthrough, which the gate does not run, that was an invisible skip. And
   two ways of undoing "require assertions" from a test or helper are now red: changing the running
   vitest configuration (`vi.setConfig`) and running tests concurrently (`.concurrent`; vitest counts
   their assertions together).
6. **Biome.** Only the root `biome.json` was restored: a nested one in the PR (`packages/x/biome.json`)
   disabled linting for its folder. Now every biome configuration comes from main.
7. **Waits.** The gate waited for each command's output to close, i.e. for any process a test left
   holding it: with no timeout if in another group, while holding the control's turn. And on cap expiry
   it killed a group id that might already belong to another. Now output goes to a file, only the
   command is awaited, and the cap kills only while the command is running. A signal interrupting the
   gate kills what it launched and deletes its trees (before, tests kept running and two installed trees
   stayed in the temp folder), and the launcher forwards the signal instead of waiting. The Linux-only
   tests' container is named and removed on hang or interruption: killing the docker client left it
   running. Reading the body with `gh` has a cap. The output folder is deleted on exit by the process
   that created it.

**Measured in the review**, on this PR with the 4 `query-slots-person` tests fixed in an unpushed
temporary branch, within the turn, with other threads loading the machine:

- The "Measured on this same PR" figures are not reproduced with the gate as left in its last commit: A
  runs 4 packages (3 complete) and 2894 main tests, not 12 packages and 4258. The rest matches: P 5449
  tests, 0 fail, 0 without assertion, 0 skipped; 41 disappear; 24 declarations, all used.
- The gate as it arrived: 281 s and 296 s, both green. Reviewed version: 278 s green under similar load;
  382 s green and 390 s red on a much more loaded machine (load 16 to 33 on 12 cores). The fixes add no
  cost: main's list changed tree, not cost.
- With the reviewed version main's list has 5473 tests (previously 5212: files failing to load with the
  PR's code were left out) and walkthroughs are compared: 87 in main, 87 in the PR. The PR's 24
  declarations still fit; none new needed.
- The loaded run's red was a 5 s timeout in A (`materialization/postgres.test.ts`, "si la clave del rol
  cambió por fuera…"), a test the PR does not change there. It is vitest's default timeout on a test
  doing real work, not a gate timeout; but the gate runs it twice (P and A) and a timeout in A requires
  declaring or rerunning. 1 timeout in 5 runs, in the most loaded one (load 16 to 19). It was not
  measured with `COMPUERTA_PARALELO=1`.

**What remains open, with minimal examples** (goes to issues; none is fixable without redoing
something):

- **P runs PR code in the same process as the rule.** `beforeEach(() => expect(true).toBe(true))` in a
  file or declared `setupFiles` lets any assertionless test through, as does an empty assertion. The
  text rule sees what is written plainly, not what is built at runtime
  (`vi[["set", "Config"].join("")]`). Mutation testing (step 3) closes this, not the gate.
- **What another change loosened is not flagged.** The review did not rerun the gate on that change (or
  others): the PR's claims about the three cases are unreproduced. That it is not flagged follows from
  the design: a main test still passing with the PR's code, same assertion count, different margin,
  triggers no rule. It would take mutation testing, or a rule requiring every changed or removed line of
  an existing main test to be declared.
- **The gate does not run the walkthroughs**, so a runtime-built skip, or one inside an `e2e/` helper,
  is unseen. The control does not check the skipped count either: proposal, its walkthrough step should
  fail if Playwright reports any skipped.
- **The preliminary steps of the PR's `scripts.test` run with `sh -c` in the trees**, and vitest and
  `pnpm-lock.yaml` are the PR's. A PR intent on deceiving could use that; it is not what an agent
  chasing green does, and review sees it.
- **`node:test` outside direct `scripts/` and `deploy/`** (`deploy/server/image-connectors.test.mjs`) is
  not in the inventory. And a `*.check.ts` (checks only `tsc` examines) can drop out of its package's
  `tsconfig.json` unflagged; checked with `contract.types.check.ts`: `tsc` checks it today, and an
  `exclude` silently stops it.

**Note (2026-11-24).** [ADR 0139](0139-not-being-able-to-look-is-not-green.md) changes two things: a
failing read (git, biome, the lists, the launcher) is red, and the PR description is fetched with
retries; if it does not arrive, the gate exits 3 without judging the PR.

**Note (2026-11-26).** [ADR 0179](0179-the-main-tree-only-receives-tests-main-can-run.md) specifies tree
C: only the PR tests main can run go on top of pure main. Those of packages main lacks are not copied.

**Note (2026-12-27).** The gate's reporter also writes what tests log to `console`, prefixed with the
test name. With only the JSON report, vitest does not print it, so a failing test's warning was lost
exactly inside the gate. It stays in each package's vitest output, saved on failure (ADR 0206). Likewise
errors belonging to no test: they print at the end, one trimmed line each, since the gate shows that
tail. If what was thrown is not an `Error`, the line says what it was.

**Note (2026-12-28).** The gate also requires `sqlserver` (`TEST_SQLSERVER_URL`), and a new service
lands whole in a single PR: `SERVICIOS`, `KNOWN_TEST_SERVICES`, the list and the variables of `ci.yml`,
and `passThroughEnv` of `turbo.json`. `scripts/test-services.test.mjs` fails if any is left behind. That
PR is judged by main's gate, which does not know the service yet: `ci.yml` passes it its list, and
manual runs must do the same (the command is in the internal log). A URL without a port and with a
protocol the gate does not know is red; before, it assumed the Postgres port and could consider a down
service up.
