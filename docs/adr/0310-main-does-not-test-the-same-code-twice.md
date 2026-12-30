# 0310. Main does not test the same code twice

Phase and task: The team, 29-Dec

- State: accepted
- Date: 2026-12-29
- Changes: 0301 (what runs on a push to main)

## Context

A pull request runs 18 checks and has to be up to date to enter main. When it enters, main ran almost
all of them again, on the same files: some 13 minutes in which it held 12 of the 20 machines that the
free plan gives at once. The pull requests that were waiting waited for that too.

## Options

1. **Remove the run on main.** Main looks at two things that a pull request does not: the private list
   of words, which a pull request from a fork does not receive (ADR 0260), and the migrations against
   the ones main had a moment ago. And code can enter without having been tested as it stays.
2. **Skip by commit: if a pull request with this commit was green, do not repeat.** A run of a pull
   request does not test its commit but its union with main. They are the same only if main has not
   moved, and with the merge button the commit in main is always another one.
3. **Skip by content.** Git gives every set of files a name, which is a hash of all of them. If the one
   of main is the one that was tested, there is nothing new to test.

## Decision

Option 3.

- `tested`, the last job of a pull request, runs only if every other one was green. It leaves an
  artifact whose name is the tree that they all checked out.
- `reviewed`, the first one on main, looks for the artifact with the tree of main and checks that its
  run was of a pull request, of this same workflow, and ended green.
- If it finds it, on main only these run: the private words and the messages of the commits, and the
  migrations. If not, everything runs, as before.

**When in doubt, everything runs.** No proof, one that expired (30 days), GitHub does not answer or
answers something else: the answer is `no`. On a pull request `reviewed` does not run, so nothing is
ever skipped there.

**What it trusts.** A pull request can change `ci.yml`, and with it what its checks do. That was
already so for the checks that main requires, and whoever accepts the pull request looks at that file.

## Consequences

- What enters main as it was tested frees its machines in about a minute.
- A failure that comes and goes had one more chance to show itself on main. It still shows itself in
  the pull requests, which run everything each time.
- Entering main with something that was not tested, for example by going around the rule, still runs
  everything.
- The condition of `tested` names each job. `needs.*` would be shorter, but in the condition of a job
  GitHub counts in it also the ones that come before, and `reviewed` is always skipped on a pull
  request: the proof was never left. Seen on the first run of pull request 61, and tried apart.
- A new job has to say if it runs on main when the code already passed, and `tested` has to wait for
  it: `scripts/ci-test-jobs.test.mjs` fails if it does not.
