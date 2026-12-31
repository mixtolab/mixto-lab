# 0357. The tests of a pull request run once, and the long checks are split further

Date: 2026-12-31. Status: proposed.

Changes: 0301 and 0316 (where the tests run, and on how many machines).

## Context

Measured in three rounds of checks of 31-Dec (runs 52966079398, 52967527884 and 52969369663):

- A round took 11.5 to 12.9 minutes and 115 to 118 minutes of machine, in 25 jobs. There are 20
  machines at once, so some jobs of a round already waited for others of the same round.
- What ends last are the walks (8 to 10 minutes a part) and the gate (its longest part, 8 to 9
  minutes, and then `Compuerta`, a little over one).
- **The tests of the pull request ran twice.** The six jobs of `suite` ran 14,904 tests of vitest
  (2,587 and 2,298 of the app, 1,933 of the connectors, 8,086 of the other packages) and 834 of the
  scripts, in 36 minutes of machine. The gate, in its phase P, ran the same 14,904 and 834, and
  judges them harder: a skipped test or one with no assertion is red, and no failure of P can be
  declared (ADR 0119).

## Decision

- **`suite` runs only on a push to main whose code no run tested**, where the gate does not run. On a
  pull request and in the queue `Pruebas` expects it skipped and the gate green. A run in which the
  suite ran there leaves no proof for the queue.
- **The conformance command keeps running on every pull request**, as a step of the first part of the
  gate (about half a minute). The test of each connector already makes the same checks; this one
  watches the command that the author of a connector runs.
- **The gate goes from 6 parts to 8, and the walks from 3 to 4.**
- **The walks do not run for a change that cannot affect them**: every changed file in `docs/`, a
  `*.md` of the root, `apps/desktop/` or `apps/chart-gallery/` (`scripts/walks-affected.mjs`). The
  four jobs stay and report green, as the image does. On a push to main they always run.
- **`Pruebas` joins and judges the gate.** There is no `Compuerta` job: after the last part, one job
  waits for a machine, not two.
- **No job runs in a cancelled run.** `Pruebas`, `Flujos` and `Everything passed` said `always()`, so
  GitHub ran them also in a run that a newer push had cancelled. They waited for a machine like any
  other job, and the new run waited for the old one to end: 3 minutes 50 seconds in run
  52973811716, 2 and a half in 52974402073. They say `!cancelled()`.
- **The gate is red on a base that does not carry it.** It used to be green, which was harmless while
  the suite ran the tests anyway.

No test stops running before a change enters main:

| What                           | Before, on a pull request | Now                                 |
| ------------------------------ | ------------------------- | ----------------------------------- |
| Tests of the packages          | `suite` and the gate      | the gate                            |
| Tests of the scripts           | `suite` and the gate      | the gate                            |
| Conformance command            | `suite`                   | the first part of the gate          |
| Walks                          | `Flujos`                  | `Flujos`, unless they cannot see it |
| Build, image, types, lint, ... | their jobs                | the same                            |

## What holds it

The gate is now the only place where the tests of a pull request run before it enters. It is main's
copy, so a pull request cannot change what reviews it. `scripts/ci-test-jobs.test.mjs` adds what the
second run gave without saying it: that the gate finds every package that `pnpm test` tests, that no
`test` script says something the gate would not do, that it takes the same script tests, and that the
conformance command has its step; also that no job runs in a cancelled run and that the gate is only
joined once its parts are green. `scripts/walks-affected.test.mjs` holds that nothing the web app is
built from uses what the walks leave aside.

What is lost: a second, independent run. A test that passes once by chance has one chance less of
being seen, and a fault of main's gate that left a kind of test out would have nothing behind it
besides its own check that no test of main disappears.

## What it should save

The three rounds replayed with the measured time of each test and walk in the new layout. The replay
does not see how long GitHub takes to start a job, nor other pull requests running at once, so today
replayed is 2 minutes short of what was measured: compare the rows with each other.

|                                   | Minutes of machine | Minutes until the end |
| --------------------------------- | ------------------ | --------------------- |
| Today                             | 116                | 10.5                  |
| Only without the second run       | 81                 | 10.4                  |
| Decided                           | 87                 | 8.3                   |
| Decided, and the walks cannot see | 61                 | 8.1                   |

Taking the second run out frees machines and little time: the time comes from splitting what ends
last. Of the last 20 pull requests merged, the walks could not see one.

## What was measured on GitHub

The first round with 8 and 4 parts (run 52976006451) ran with three other pull requests; the second
(run 52982832810) with the gate already joined in `Pruebas`, when fewer jobs were waiting:

|                                       | Before, three rounds | First after | Second after |
| ------------------------------------- | -------------------- | ----------- | ------------ |
| Longest part of the gate (average)    | 9.4 (7.9)            | 7.6 (6.5)   | 8.0 (6.4)    |
| Longest part of the walks (average)   | 9.8 (8.2)            | 8.1 (7.4)   | 7.6 (7.2)    |
| Minutes of machine                    | 115 to 118           | 90          | 89           |
| Minutes from the push until mergeable | 11.3 to 12.9         | 40.6        | 19.3         |

The last row does not compare like with like: the rounds of before had the machines almost to
themselves and the two after did not. In the first the median job waited 8 minutes for one of the 20
machines and the worst 23; in the second, 2 and 8, and `Pruebas` alone waited 4. The second replaced
a round that was running (run 52982631350): its jobs were marked cancelled within seconds of the push.

## Left out

- **Running in the gate only the tests of what a change can reach.** It would cut what most changes
  wait for, and it changes what the gate demands (ADR 0119): it is the owner's decision.
- **Under five minutes from the push until mergeable.** This does not get there. Alone, a round still
  takes some nine minutes, and with a few pull requests pushed together they ask for more machines than
  the 20 there are. A part of the walks spends two and a half minutes before its first test (setting
  up, building and starting the installations), so more parts alone stop near six minutes. What could
  get there, all of it the owner's decision: more machines at once (the Team plan gives 60, at 4 USD a
  month for each member, with one member today), more parts to use them, and then either fewer tests for
  each change or larger machines, which are paid by the minute also for a public repository. On
  31-Dec the owner chose to stay on the free plan.
- **Weighing the tests again** (`scripts/compuerta/reparto.mjs`) so that the parts come out more even:
  it is code of the gate and counts from the next pull request on.
