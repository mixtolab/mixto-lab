# 0301. The tests run on several machines at once

- State: accepted
- Date: 2026-12-29
- Changes: 0119 (how the gate runs, not what it judges) and 0260 (one job for all the tests)

## Context

The check `Pruebas` took 73 minutes on a pull request, one thing after another on a single machine
of 4 cores (pull request 4, measured on 2026-12-29):

| Step                                                               | Minutes |
| ------------------------------------------------------------------ | ------- |
| Script tests of `pnpm test`                                        | 8       |
| Tests of the packages and the app                                  | 24      |
| Gate: list the tests of main                                       | 5       |
| Gate: run every test of the pull request again, with its own rules | 22      |
| Gate: script tests again                                           | 9       |
| Gate: the rest                                                     | 4       |

A mistake in a declaration was only known at the end, and cost another hour.

## Options

1. **A larger machine.** It costs money, and the tests share one database server: more threads make
   them miss their deadlines (ADR 0260).
2. **Skip in the gate what the suite already ran.** It saves the 22 minutes, but the gate would have
   to believe a run that did not follow its rules.
3. **Skip tests by what changed.** A wrong guess lets a failure into main.
4. **Several machines at once.** Standard machines are free in a public repository. Nothing is
   removed. It takes some care that no test is lost on the way.

## Decision

Option 4.

- `suite` runs `pnpm test` in three jobs: the app, everything but the app, and the scripts with the
  conformance suite. The second is defined by exclusion, so a new package is always in one of them.
- The gate runs in parts. `gate-part` (five jobs) runs the long units: the list of the tests of each
  package, the run of each package and each script test file. The app is cut in slices with
  `--shard`. Each part leaves its results in a file per unit.
- `gate` joins them, runs what is left (the new tests against the code of main, and under load) and
  judges with the same code as before. It does not run again what the parts ran.
- `Flujos`, the walks in the browser, runs in three jobs with the `--shard` of Playwright. Each walk
  starts with an empty installation, so none depends on another.
- `Pruebas` and `Flujos` are still the required checks. Each is green only if every one of its jobs
  is; one that was skipped or cancelled makes it red.
- On a developer's machine nothing changes: without `--parte` or `--juntar` the gate runs whole.

**It fails closed.** Each result carries the two revisions it was made with. If one is missing or
belongs to another run, the gate ends with an error, never green.

**What the parts can be trusted with.** The code of the pull request runs in the same machine that
writes the results, and it already did when the gate was whole: that has not changed. The code of the
gate still comes from main, in the parts too.

## Consequences

- The wait is that of the longest job and not the sum. The gate in main has to know how to split
  before it can: the pull request that brings this change still runs it whole.
- Measured on the first pull request that used the parts (41): 20 minutes from start to end, before
  the walks were split and the parts evened out.
- A pull request uses up to 18 jobs, and the account runs 20 at a time: with three open at once,
  some wait.
- The seconds of each package in `reparto.mjs` only balance the parts. If they grow old, one part
  takes longer; nothing is left out.
