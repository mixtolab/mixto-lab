# 0365. The merge queue builds two pull requests at once

Phase and task: The team, 31-Dec

Date: 2026-12-31. Status: accepted, and on in the settings of GitHub since 31-Dec. It replaces one
setting of [ADR 0356](0356-pull-requests-enter-main-through-a-merge-queue.md): build concurrency.

## Context

With one round at a time, a queued pull request waits for every round ahead of it: on 31-Dec pull request
129 waited 15 minutes for its round to start. ADR 0356 kept it at one until someone had looked at what a
round compares with when another entry is ahead.

## Decision

Build concurrency is 2. Nothing else changes: pull requests still enter one at a time, in order, each
only if its checks pass.

## What was seen

Raised at 17:32 UTC with three entries in the queue: the round that was running went on, and no entry
left.

- **The base is right.** The second round (run 53009113464, pull request 128) had as base the head of the
  round ahead (`66722842`, pull request 130), not `main`, and its gate compared the five files of its own
  pull request.
- **It saved less than expected.** A full round asks for close to the twenty machines of the free plan
  when it starts, so two of them wait for machines. That second round took 15.6 minutes from its first job
  to its last, and one job waited 6.9 minutes for a machine; the round of pull request 129, alone and with
  about the same work (86 and 88 machine-minutes), took 9.8 and waited 0.6. Pull request 128 entered at
  17:48:59; with one round at a time it would have entered some 2 to 7 minutes later (calculated).

## What follows

- While two rounds run, the pushes to pull requests outside the queue wait longer too.
- If the entry ahead fails, the one behind is built again.
- The second round runs the gate as the round ahead leaves it, not yet in `main`. It enters only if that
  one does, and then that gate is the one in `main`.
- To go back, build concurrency is set to 1.

## Not tried

A failure of the entry ahead while two are building, and any number above 2.

## What was discarded

- **One round for several pull requests.** GitHub does not do it: each entry has its own round.
- **Letting a failed entry in when the last one passes.** It lowers what is asked.
