# 0301. The tests run on several machines at once

Phase and task: The team, 29-Dec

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
  package, the run of each package and each script test file. It also runs the two repeats of the new
  or changed tests: against the code of main, and with the machine loaded. A package with many files
  is cut in slices with `--shard`. Each part leaves its results in a file per unit.
- The run under load goes last in each part. Each machine loads itself and looks at what was left
  behind, and leaves both answers. One that could not load, or that finds something, is red for all.
- `gate` joins them, does what is left (the lint and the lists of walks) and judges with the same code
  as before. It does not run again what the parts ran.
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
- The two repeats were in `gate` at first. In pull request 45, which changes 76 test files, they took
  22 of its 23 minutes, on a single machine. One that touches 500 would not have fitted in the time a
  package is given. That is why the parts run them too.
- A pull request uses up to 18 jobs, and the account runs 20 at a time: with three open at once,
  some wait.
- `reparto.mjs` knows the seconds of the slow test files, and works out from them how long each run or
  slice takes: what its slowest file does, or all of them in turns if that is more. They only balance
  the parts. If they grow old, one part takes longer; nothing is left out. Each part writes in its log
  what every unit took and what was expected of it.
- Until 2026-12-29 every slice of a package counted the same, and those of `apps/web` go from 20 to 170
  seconds. In pull request 52 one machine worked for 33 minutes and another for 18. Handing out again the
  times measured in four runs, the longest part goes from 33 to 25 minutes, from 16 to 13, from 13 to 9
  and from 11 to 7.
- The longest test is one of the scripts, whose turn comes when the machines are already full. Its place is
  set aside at the start (`plan`), and the rest is handed out around it.
