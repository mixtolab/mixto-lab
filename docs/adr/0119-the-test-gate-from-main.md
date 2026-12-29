# 0119. The test gate from main

Date: 2026-11-23. Status: accepted, reviewed. N3, of maintenance, step 2 of
the underlying proposal. It also closes another change (the S3
suites are not skipped silently). It goes through a review of its own: it touches sensitive paths (`ci.yml`, the gate
itself and the tests of `packages/connectors/src/`). What is marked as a proposal was not asked for.

## What was happening

14 of 14 PRs of the measured series came out with serious ones, and part of it came from tests: loosened ones, ones that did not
run, or with figures that the agent wrote ("N of M fail with main") and nobody could reproduce.
Measured on main (8eaa112) before this decision:

- 30 of 5380 vitest tests had no assertion at all (8 files): 14 type ones that only
  `tsc` looks at, 5 that walked an empty list, and 4 that had just come in with another change.
- 3 tests were always skipped, also on GitHub: those of `transaction_timeout`, which ask for Postgres
  17 while the whole environment uses 16.
- A builder ran without `TEST_REDIS_URL` and skipped, without it being seen, 3 Redis suites (about 130
  tests). Without S3 a whole file suite and about 12 walks fell.
- Nothing prevented a PR from changing `vitest.config.ts` (excluding files, raising deadlines), deleting or
  renaming a test, adding a skip mark, or changing `biome.json`.

## Decision

**A gate, in `scripts/compuerta/`, that runs from a copy of main and not from the PR's
tree.** `~/.mixto/compuerta.sh` launches it (its text is `scripts/compuerta/lanzador.sh`): it takes the folder
`scripts/compuerta` of the main commit with `git archive` and runs it on the PR's tree already merged
with main. If main does not bring it yet, it says "does not run" (that is how the PR that brought it went in); since it
brings it, it is mandatory. What a PR changes in the gate holds for the next PR, not for it.
In `ci.yml` it is taken from the PR's base commit with `git show`, the same way.

Before running anything it checks: that `MIXTO_TEST_REQUIRE_SERVICES` brings `postgres,redis,s3,pg17`;
that each service answers (Postgres and Postgres 17 by connection, Redis with `PING`, S3 over HTTP); that
main is an ancestor of the tip; and that the tree is saved. Each package runs with a generous time
cap (15 minutes) that is only a net against a hang, and it says "did not finish: possible
hang"; the cause of a hang from a service that is down is closed by the check above.

It runs, with flags set by the script and not by the PR's configuration (`--expect.requireAssertions`,
`--allowOnly=false`, `--retry=0`, without `--passWithNoTests`):

1. **P, the PR's tests.** All of them. A test without assertion, skipped, pending or `todo`, by whatever
   way, is red and **cannot be declared**. One that fails, too. An error that is not of a
   test (a rejected promise not caught, which leaves vitest with a code other than zero and all
   tests in green) is also red.
2. **A, main's tests against the PR's code.** In a separate tree, with the test-side files
   (`*.test.*`, `testing/`, `conformance/`, `e2e/`, `test-*`, the configurations of
   vitest, vite and Playwright) **as they are in main**: the list of patterns lives in the script, so a
   PR cannot shrink it. It runs what the PR touches: the test files it changes, deletes or
   renames; the whole package where it changes its vitest configuration (or where it adds one to a
   package that did not have it); and, if it changes a test helper, its package and all those that depend
   on it (the helper of `@mixto/db/testing` is used by other packages). What the PR adds is not
   repeated: main does not have it. What it leaves identical already ran in P. In A assertions are not required (that is
   required by P of the PR's tests): one of main older than the gate is not this PR's fault. If a
   test of main fails, does not load, one of its hooks fails or it is skipped with the PR's code, the PR
   has to declare that this change of behavior is on purpose.
3. **No test of main disappears.** Main's list comes from pure main (its code, its
   configuration and its helpers, with nothing of the PR; see "Changes from the review") and is compared with what
   ran in P. It is listed with vitest and a name filter that nothing meets, which collects all
   tests with their final name and runs none (`vitest list` leaves the titles of
   `it.each` unexpanded), and with `playwright test --list`; the renamed ones are paired with
   `git diff -M`. One that is missing (deleted, renamed, excluded by the configuration) is declared.
   Those of `node:test` of the scripts and of the deployment follow the same rule; those that are only for
   Linux run in a Linux container if the control runs on another system.
4. **Text, on the diff.** A mark that skips, isolates or leaves pending a test on an added
   line of a test file is red (it is not declared; a helper that skips something is seen by the
   run, which lets no skipped test through). A test file with fewer assertions than
   in main, a new lint or type suppression, or a change of `vitest.config.ts` that is not a
   reservation of connections (a line with the path of a test file and a number) or a comment,
   are declared. `biome check` runs with main's `biome.json` over the
   PR's tree.
   _Note of 2026-12-27:_ when looking for those marks, what goes in a "…" or
   '…' string about which there is no doubt does not count: a title with «de todo: …» left the gate red with no way of
   declaring it. When in doubt the whole line is looked at (a file with JSX, a backtick, a
   comment closing, an odd line ending, a line that continues the previous one or what follows
   a `/` or a `<`), so a text in a template, a regular expression or a comment is still
   red. The masking of `codigo.mjs` is not used: it is not a parser, and where it is wrong it would hide
   a mark that only this rule sees (the gate does not run the walks).
5. **The "N of M" figures.** In a third tree (complete main with only the new or changed tests
   of the PR) those tests are run and the gate prints how many fail with main's code. It is
   informative: the control calculates them and the PR does not write them, it quotes them.
   _Note of 2026-11-24:_ since [ADR 0139](0139-not-being-able-to-look-is-not-green.md) (part 2, K1) this
   step is no longer only informative: a new or changed test that passes with main is declared, and not
   being able to run it or read it is red. The figures are still quoted.

**How the PR declares.** In its body, a `compuerta` block with one line for each thing the
gate printed (`cambia-conducta`, `cambia-conducta-archivo`, `quita`, `quita-archivo`,
`afloja`, `supresion`, `config`), with a reason of at least eight characters. The gate
prints the line ready to paste: the agent copies and writes only the reason, without figures. A
declaration that does not correspond to anything the gate flagged is an error (nothing is pre-declared). The
body is data: it is read with a fixed expression. Declaring does not force the review of its own: the summary
says "DECLARA n" and whoever reviews reads the reasons (proposal, the team, 23-Nov-2026).

**Services (approved proposal).** `MIXTO_TEST_REQUIRE_SERVICES` now includes `postgres`, `redis`,
`s3` and `pg17`. The S3 suites move to `serviceSuite`, the walks that skipped because of S3 to a helper
that fails if the run requires S3 (`apps/web/e2e/servicios.ts`), and the 3
`transaction_timeout` tests to `postgres.transaction-timeout.test.ts`, against a separate Postgres 17
(`TEST_PG17_URL`; in `ci.yml` and in the control, a container; per thread, another). For the connectors
to use them without depending on the platform, `serviceSuite` and the service rules (`services-env`)
move to `@mixto/connectors/testing/services` (its own subpath: the `testing` index does not import
vitest); `@mixto/platform/testing/services` re-exports them.

**What exists is fixed here, without a list of exceptions.** The 26 tests without assertion of 7 files
(the other 4, of `query-slots-person.test.ts`, are fixed by another change): those that walked an empty list
are not registered when there is nothing to walk, and a new test pins down what those types are; those of
`client_encoding` are not registered for an encoding that keeps the bytes; the shared cache
is declared when registering the suite (`{ shared: true }`) instead of exiting on its own; that of "two instances
prepare at once" now checks the result; and the 14 type ones move to
`contract.types.check.ts`, which only `tsc` looks at, because there is nothing to run.

## Measured on this same PR

The gate of this PR, run on its own branch (with the 4 tests of `query-slots-person` of
another
change fixed in a temporary branch, because they are not yet in main): P 5449 tests, 0 fail, 0 without
assertion, 0 skipped; A 4258 tests of main in 12 packages; 41 disappear (all declared, 24
declarations in total, with their reason); 251 s the whole gate, over about 7 min of the control (+60 %:
P and A run almost each what `Pruebas` does). One run of four on the branch had two 5 s deadlines
expire with the machine loaded, in tests the PR does not touch. If the time weighs, run P
can replace the control's `Pruebas` step (−2 min), in exchange for `Pruebas` no longer checking that
turbo lets the variables through, which was the error of ADR 0107; it is not done in this PR.

On the three yardstick cases, already reviewed (other changes as they went into main): the
gate asked to declare 2 tests that disappear in another change and one test of main that is skipped in other
changes, nothing of its own. **It did not flag what another change loosened in `query-slots`**: it changed margins and
not the number of assertions. Only the review or mutation see that.

## What is assumed, and what happens if it fails

- **That the list of test-side patterns is complete.** A test helper outside
  those patterns (a loose `foo-helpers.ts`) is not restored from main, and a PR could weaken it. The
  review and the list growing mitigate it; the cost is a weaker test, never a lost datum.
- **That a PR edits `ci.yml`.** A PR can remove the gate's step from its own `ci.yml`.
  The script cannot close it: `.github/workflows/` becomes a sensitive path (review of its own) and, while
  Actions is stopped, the one that rules is the local control, which is outside the repo. If Actions comes back,
  the step must be a required check on GitHub.
- **That a test made to deceive exists.** Swapping a precise assertion for an empty one with the
  same number of `expect`, or a test that decides whether to run depending on the environment, are not seen by this
  gate; the review sees them and, later, mutation (step 3).
- **An intermittent test of main that fails in A** is seen as a change of behavior and has to be
  declared; there are no retries (`--retry=0`), because hiding a flaky test is what one wants to
  avoid. The test is fixed.

## What is left out (it goes to the PR's "What remains open")

- Counting assertions in `node:test` and in Playwright: they have no "require assertions". Skipping is
  stopped by the text, the required services and, in `node:test`, the reading of the TAP.
- Running again in A the Playwright walks that the PR changes or deletes: it asks for building the app,
  fixed ports and the turn. Today they are listed and compared; the skip of a walk is stopped by the text.
- Mutation as a gate (step 3 of the proposal): it is not decided.

## For the tasks that follow

- **A new test** carries at least one assertion and no skip mark. It does not ask for its own
  retries, does not run at the same time as others (`.concurrent`) and does not change the running vitest
  configuration. A configuration with `test.projects` has to fix in each project
  `expect.requireAssertions: true`, `retry: 0` and `allowOnly: false`: the gate's flags do not
  reach the projects, and without that it is red. If it needs a
  real service, it uses `serviceSuite` (vitest) or `exigirS3` / `checkService` (walks); the service
  is added to `KNOWN_TEST_SERVICES` and to `SERVICIOS` of `scripts/compuerta/servicios.mjs`.
- **A new test helper** goes in a folder `testing/`, `conformance/`, `e2e/` or with a name
  `test-*`; if not, the gate does not treat it as test-side.
- **Before opening the PR**, the builder runs `~/.mixto/compuerta.sh . origin/main` and pastes in the
  body the declarations it prints.
- **Changing the gate** goes through a review of its own and holds from the next PR. Each rule has its
  test in `scripts/compuerta.test.mjs`; a new rule brings its own.
- It is measured again after the first 6 PRs built with the gate: serious ones per class and per PR, and rounds
  of review (the internal log).

## Changes from the review

Own review (Fable 5.2, high effort, 2026-11-23). The review tried to dodge the gate
with fake repos and with the real PR. What follows used to pass green and no longer does. Points 1 to 6
each have their test in `scripts/compuerta.test.mjs`, which fails with the gate as it arrived at
the review. Of point 7 the waiting, the cap and the cut by a signal have a test; the container
was checked by hand in both directions (with the previous one it is left running, with this one it is deleted), and the
cap of `gh` and the rule on `sequence.concurrent` in the configuration have no test.

1. **The list of main's tests came from a tree with the PR's code.** It was enough to change something
   outside the test side for a test of main to be deleted from both lists at once and
   nobody to miss it: shrinking in the code the data that an `it.each` walks, or adding a
   `vite.config.ts` with `exclude`. Now the list comes from **pure main** (tree C before putting
   the PR's tests on top), without the cost of another installation. To list no service is required
   (`MIXTO_TEST_REQUIRE_SERVICES` counts for running): that way main lists even if it does not yet know a
   name the PR introduces. A test of main that does not load in main itself is red.
2. **Declaring the walks' folder turned off their comparison.** If main's walks could not be
   listed with the PR's code, a single line (`cambia-conducta-archivo: apps/web/e2e`) left
   the whole list uncompared, and a deleted walk passed. This same PR declared that line.
   Now the comparison uses the list of pure main and does not depend on that declaration. The promise of the
   walks had no test; now it has one, with real Playwright.
3. **`vite.config.*` is vitest configuration.** Vitest loads it if the package has no
   `vitest.config.*` (5 packages, among them `connectors`, `query` and `core`). It was not seen as a change
   of configuration nor restored from main in A.
4. **The flags did not reach the projects.** With `test.projects` in the configuration, vitest does not
   apply `--expect.requireAssertions`, `--retry` or `--allowOnly` to the projects: a test without
   assertion passed P just by declaring the configuration change. And a test can ask for its
   own retries (`{ retry: 3 }`), which beat the flag. The gate adds a reporter of its own
   (`reportero.mjs`, which vitest loads from the copy of main): it looks at the **already resolved** configuration
   of each project and each test that passed after retrying. Both things are red and cannot be
   declared. If the reporter leaves nothing, the run is not taken as good.
5. **Text rules.** A line that starts with a closed block comment and goes on with code
   (`/* */ it.skip(`) was taken for a comment; in a walk, which the gate does not run, that was
   a skip nobody saw. And two ways of undoing "require assertions" from a test or
   a helper become red: changing the running vitest configuration (`vi.setConfig`) and running
   tests at the same time (`.concurrent`; vitest counts the assertions of all of them together).
6. **Biome.** Only the root `biome.json` was restored: a nested one of the PR (`packages/x/biome.json`)
   turned off the lint of its folder. Now every biome configuration comes from main.
7. **Waits.** The gate waited for the output of each command to close, that is, for
   any process that a test left loose with that output open: without a deadline if the process
   was in another group, and with the control's turn taken. Besides, when the cap expired, it killed a group
   number that could already belong to another. Now the output goes to a file, only the command is awaited, and the
   cap kills only while the command has not finished. If a signal cuts the gate, it kills what
   it launched and deletes its trees (before, the tests kept running and two installed trees
   were left in the temporary folder), and the launcher passes the signal on instead of waiting for it to end
   on its own. The container of the Linux-only tests has a name and is deleted if it hangs or if
   it is cut: killing the docker client left it running. Reading the body with `gh` has a cap.
   The folder where it saves the outputs is deleted on exit by the process that created it.

**Measured in the review**, on this PR with the 4 tests of `query-slots-person` fixed in a
temporary branch that is not pushed, inside the turn and with other threads loading the machine:

- The figures of "Measured on this same PR" are not reproduced with the gate as it was left in its
  last commit: A runs 4 packages (3 complete) and 2894 tests of main, not 12 packages and 4258. The
  rest matches: P 5449 tests, 0 fail, 0 without assertion, 0 skipped; 41 disappear; 24
  declarations, all used.
- The gate as it arrived: 281 s and 296 s, both green. The reviewed one: 278 s green with a similar
  load; 382 s green and 390 s red with the machine much more loaded (load from 16 to 33 on 12
  cores). The fixes do not make it more expensive: main's list changed tree, not cost.
- With the reviewed one main's list brings 5473 tests (before 5212: the files that did not load with
  the PR's code were left out of the inventory) and the walks are compared: 87 in main, 87 in the
  PR. The PR's 24 declarations still fit and no new one is needed.
- The red of the loaded run was a 5 s deadline expired in A
  (`materialization/postgres.test.ts`, "si la clave del rol cambió por fuera…"), a test the PR
  does not change in that. It is vitest's default deadline on a test that does real work,
  not a deadline of the gate; but the gate runs it twice (P and A) and an expiry in A
  asks for declaring it or repeating. It was 1 expiry in 5 runs, in the most loaded one (load from 16 to 19).
  It was not measured with `COMPUERTA_PARALELO=1`.

**What remains unclosed, with its minimal example** (it goes to issues; none is fixed without redoing something):

- **P runs PR code in the same process as the rule.** `beforeEach(() => expect(true).toBe(true))`
  in a file or in a declared `setupFiles` lets any test without assertion through; the same an
  empty assertion. The text rule sees what is written in plain sight, not what is built while running
  (`vi[["set", "Config"].join("")]`). Mutation (step 3) closes it, not this gate.
- **What another change loosened is not flagged.** The review did not run the gate again on another change
  (nor on others): what the PR says of the three cases is left without reproducing. That it does not
  flag it follows from how it is built: a test of main that keeps passing with the PR's code, with
  the same number of assertions and with another margin, fires no rule. It would take
  mutation, or a rule that asks to declare every changed or removed line of a test that was already
  in main.
- **The walks are not run in the gate**, so a skip built while running, or inside a
  helper of `e2e/`, is not seen. The control does not look either at how many were skipped: it is proposed that its
  walks step fail if Playwright reports any skipped.
- **The preliminary steps of the PR's `scripts.test` run with `sh -c` in the trees**, and the vitest and the
  `pnpm-lock.yaml` are the PR's. A PR that wanted to deceive could do it that way; it is not what
  an agent looking for green does, and the review sees it.
- **`node:test` outside direct `scripts/` and `deploy/`** (`deploy/server/image-connectors.test.mjs`)
  does not go into the inventory. And a `*.check.ts` (the checks that only `tsc` looks at) can leave
  its package's `tsconfig.json` without anything flagging it; checked with
  `contract.types.check.ts`: `tsc` does look at it today, and with an `exclude` it stops looking at it silently.

**Note (2026-11-24).** [ADR 0139](0139-not-being-able-to-look-is-not-green.md) changes two things: a
reading that fails (git, biome, the lists, the launcher) is red, and the PR's description is asked for with
retries; if it does not arrive, the gate exits with 3 without judging the PR.

**Note (2026-11-26).** [ADR 0179](0179-the-main-tree-only-receives-tests-main-can-run.md)
specifies tree C: on top of pure main only go the PR's tests that main can run. Those of
a package that main does not have are not copied.

**Note (2026-12-27).** The gate's reporter also writes what the tests say through
`console`, with the test's name in front. With only the JSON report, vitest does not print it, so
the warning a test leaves when it falls was lost precisely inside the gate. It stays in the
vitest output of each package, which is saved when it falls (ADR 0206). The same with errors that are not
of any test: they come out at the end, one line each and trimmed, because the gate shows
that end. If what was thrown is not an `Error`, the line says what it was.

**Note (2026-12-28).** The gate also requires `sqlserver` (`TEST_SQLSERVER_URL`), and a new
service goes in whole in a single PR: `SERVICIOS`, `KNOWN_TEST_SERVICES`, the list and the variables of
`ci.yml`, and `passThroughEnv` of `turbo.json`. `scripts/test-services.test.mjs` fails if any
is left behind. That PR is judged by main's gate, which does not yet know the service: `ci.yml`
passes it its list, and whoever runs it by hand has to do the same (the command is in
the internal log). An address without a port and of a protocol the gate does not know is red;
before, it assumed the Postgres port and could take as up a service that was not.
