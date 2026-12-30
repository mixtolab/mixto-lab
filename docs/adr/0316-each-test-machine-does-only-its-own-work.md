# 0316. Each test machine does only its own work

Phase and task: The team, 30-Dec

- State: accepted
- Date: 2026-12-30
- Changes: 0301 (into how many jobs the tests are split) and 0310 (what `agnostic` runs)

## Context

Measured in the 17 whole runs of a pull request between 2026-12-30 01:48 and 13:41 UTC, in minutes from
the start of the run:

|                                           | Median | Worst |
| ----------------------------------------- | ------ | ----- |
| Whole run, alone (7 runs)                 | 14.2   | 20.3  |
| Whole run, waiting for machines (10)      | 20.1   | 26.1  |
| Alone: the last suite ends                | 12.4   | 19.8  |
| Alone: the last part of the gate ends     | 10.6   | 12.0  |
| Alone: `Compuerta` ends                   | 13.4   | 15.2  |
| Minutes of machine, all the jobs of a run | 113    | 126   |

Two paths of almost the same length decide when a run ends, so shortening one alone changes little:

- **The three suites.** Each is a single machine: 10 to 11 minutes, of which 2 are preparing it.
- **The gate.** Its longest part, and then `Compuerta`: two and a half minutes, of which some 45 seconds
  are its work. The rest prepares services and a browser.

Some of that time was spent on things nobody needed:

- `Regla de agnosticismo` ran the tests of `scripts/` and `deploy/`, 6 minutes, with the same command, on
  the same files and in the same run as the suite.
- The nine jobs with services installed a Chromium that one test of `packages/charts` uses. It takes
  20 seconds, and in one run the download of its system packages took 353: that run lasted 20 minutes.
- Each suite checked the types of the packages it uses, which `Tipos` checks whole.

- GitHub's `services:` brings the eight images one after another, 52 to 81 seconds, and holds the job
  until they all answer. Only then does it install the repo and the browser, 40 to 50 more.

The parts of the gate are well handed out: with the times of six runs, the longest one would take 420
seconds, and 375 in a perfect split. What moves them is how fast the machine of the day is. Measuring the
weights again would not help.

## Options

1. **Trust the gate and remove the suite on a pull request.** The gate already runs every test, with
   stricter rules. It would save the most, but it removes a check: it is not decided here.
2. **More tests at once on each machine.** They miss their deadlines (ADR 0260).
3. **Cache the containers and the browser.** They would still have to be brought from the cache, and it
   is one more thing to keep fresh. It was not measured.
4. **Split the suites, and take out of each job what it does not use.**

## Decision

Option 4.

- `suite` runs in six jobs: the app in two slices, the connectors, the rest of the packages, and the
  scripts in two slices, one of them with the conformance suite. The rest is still defined by exclusion.
- Turbo runs the suites with `--only`: without the types, which `Tipos` checks.
- `Regla de agnosticismo` runs only its two checks. They use no dependency, so it installs nothing.
- The gate runs in six parts and not five.
- Only the suite of the packages and the parts of the gate install the browser, without the whole Chrome
  that nobody opens. If the test moves to another job, it fails there: it is not skipped.

- `scripts/ci-services.sh` starts the services, all at once and in the background, while the job installs.
  They are in `.github/test-services.yaml`. The job waits for them before its tests, and fails if they do
  not answer.
- `Compuerta` starts them only while the gate in main asks for them.

Nothing stops being checked: `scripts/ci-test-jobs.test.mjs` asks turbo which packages each job runs, and
fails if one is missing or repeated, or if a slice is.

## Consequences

- Measured on GitHub, the longest path of a run without the wait for machines went from a median of 13.5
  minutes and a worst of 19.7 (17 runs) to 11.3 and 11.5 (3 runs). With several pull requests at once the
  wait for machines is added, and this does not shorten it: a run took 27 minutes that way.
- A pull request uses 22 jobs, and the account runs 20 at a time. Six of them end in about a minute, so
  the last two wait little. The minutes of machine stay about the same: what the new jobs take to prepare
  is what was removed.
- Joining the parts of the gate asks for no service: it reads their reports and runs no test. The gate says so
  in `scripts/compuerta/servicios.mjs`, and `Compuerta` starts the services only if the gate it takes from
  main does not say it. A part without one of its services is still red.
- The end-to-end tests of the gate were one file of five minutes, and a file is the smallest thing that can be
  handed to a machine. They are seven files, by topic, with the same tests. What they share is in
  `scripts/compuerta/testing/gate.mjs`.
