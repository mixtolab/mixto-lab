# 0073. The async driver's deadline and the change notice with everything hidden

Phase and task: F1

Date: 2026-11-20. Status: accepted, reviewed.

Another pending item (two Codex findings: other changes). It touches a sensitive route
(`apps/web/src/server/query-run.ts`): it carries a review of its own.

## What was wrong

1. In a connector with `async_jobs`, `estimate`, `start` and `check` ran with the job's signal but with
   no deadline. The direct path does have it (`withinTime`, ADR 0031). A `check` that never responds
   left the call waiting forever: the heartbeat kept renewing the claim, the connection's slot was not
   released and the job's deadline cut nothing off. Also, `stop` (stopping the job at the source) had no
   deadline either: a connector that hangs in `check` may hang there too.
2. The schema change notice (ADR 0038) compared against the columns the published version saved minus
   those hidden by policy (ADR 0032). If all of them were hidden, the baseline was left empty, and
   `observeResultSchema` read that empty list as "the version saved no columns, there is nothing to
   compare with". A new column at the source, which nobody had classified and therefore comes through,
   raised no notice.

## Decision

**Deadline.** The driver's calls to the source (`asyncDriver`, `query-jobs.ts`) go through `withinTime`
with the time the job has left, and the error still reports the query's total time. Waiting stops when
the deadline is reached or on cancel, whether or not the connector responds, and the signal the call
receives fires in both cases. Nothing was added to `query-run.ts` for this: the receipt and `stop` live
in the driver, so the deadline goes there.

- Expired `check`: the job at the source is asked to stop and the query fails with `timeout`. Canceling
  a hung `check` also cuts it off: the job is stopped there and ends up canceled.
- Expired `start`: if the connector returns its receipt afterwards, nobody saved it and the session has
  already closed. Whoever receives it late stops the job with a new session (`stopSourceJob`).
- Expired `estimate`: there is no job at the source to stop.
- `stop` has its own deadline, `STOP_GRACE_MS` (10 s; `stopGraceMs` in the dependencies, only so that a
  test can lower it). **The wait for `stop` happens before the slot is released**: in serverless,
  whatever runs after responding is cut off, so stopping in the background would mean stopping halfway.
  The cost is that, if the source does not respond to the stop, the slot is released up to 10 s after
  the deadline. If the job cannot be stopped, it keeps running at the source until the deadline it was
  given at launch (`timeoutMs`), and the slot is released regardless: the query has already ended for
  whoever asked for it.

**Notice.** `observeResultSchema` receives everything the version saved and the list of hidden columns
separately, and decides on its own: with no saved columns it does not compare; with saved columns it
always compares, against what was saved minus the hidden ones, even if that is an empty list.
`noteResultSchema` (`query-run.ts`) no longer filters on its own, so no caller can empty the baseline by
hiding columns.

No saved shape or version changes: the baseline is not saved, it is built on each run. A dataset
published before this fix with everything hidden has no saved notice (it was never compared); the first
run compares it and warns only about what really changed. If it had an old notice from when there were
visible columns, that first run replaces it with the current state, as happens when a single column is
hidden.

## What is assumed and what happens if it fails

- A connector that does not look at the signal keeps its hung call running in the background after the
  deadline. Nothing is lost or corrupted: the query already ended, its slot was released, and the late
  result is discarded.
- A call cut off (serverless) halfway through `stop` leaves the job at the source until its own
  deadline. The same happened before this fix.

## For the tasks that follow

- A new connector with `async_jobs` does not need to set deadlines of its own for the query to end, but
  it is worth having it watch the signal, so it stops spending as soon as the deadline is reached rather
  than when it finishes on its own. The connector guide (task 20) can say it.
- Whoever calls `observeResultSchema` passes the complete saved columns and the hidden ones
  separately; never the already filtered list.
- Without a resident process, a hung `check` holds the call until the job's deadline, which may exceed
  the function's maximum time. If the function is cut off, the claim expires and the next call takes the
  job back (since it has a receipt it is not marked interrupted), and the job ends at its deadline. No
  per-call deadline was invented: it remains open in the PR.

## Changes from the review

A review of its own (2026-11-20), in another session and from scratch. No serious findings: the review
did not change any code. The minor ones were left in the review report, for an issue.

**What the review measured and holds**

- The 8 deadline tests fail with main's `query-jobs.ts`, and 3 of the 6 of the notice fail with main's
  `dataset-schema.ts` and `query-run.ts`, as the PR says. No existing assertion changed; `makeDeps` now
  wraps the memory connector for all the file's tests, and when no failure is requested lets each call
  through unchanged. When one piece of the fix at a time is deliberately removed (stopping the late
  receipt of `start`, stopping when `check` expires, the `stop` deadline), some test fails in all three
  cases.
- **Two instances.** With a hung `check`, the claim was expired by hand and a second call took the same
  job, before and after the deadline, with the first still alive. In both cases: a single query launched
  at the source, a single row in the history, no slot taken, and the job closed with `timeout`. Whoever
  arrives second does not relaunch anything: it follows the same receipt.
- **Without a resident process.** With a 4 s deadline and a hung `check`, the tasks call was held for 4
  s. Another job picked up in the same call finished in 31 ms, and whoever had asked for the query could
  check its state in 2 ms: no user request waits for the driver. What waits is the tasks call's response
  and the cleanup of expired items, which runs afterwards.
- **The notice.** With everything hidden and a new column, `added` is also left through the queue. With
  a mix of hidden and sensitive ones and an unchanged source, nothing is left. During comparison, a
  hidden column is in neither the baseline nor what is measured, so the comparison does not name it.
- **Who reads the notice.** A saved notice is not recalculated when the policy changes. It was measured:
  `salario` arrives, `added` is left, afterwards it is classified as hidden, and the notice keeps naming
  it, with its type, until the next run, which removes it. This already happened in main when any column
  was hidden. The notice comes out only through `listDatasets` and `getDataset`, which ask for
  `query.edit`, and through the audit, which asks for `audit.view`. ADR 0032 says that whoever edits
  queries sees the names of all columns, also those of a hidden one: nobody without that permission
  receives it.

**Clarifications to this ADR**

- **"The wait for `stop` happens before the slot is released".** With a `check` and a `stop` hung in the
  same session, and the real `stop` deadline (10 s), it was measured: 1 s deadline, slot released at 11
  s. The issue's "before 5 s" holds when `stop` answers. In the hung case the job at the source did not
  stop; the deadline it was given at launch cuts it off.
- **"Canceling a hung `check` also cuts it off: the job is stopped there".** That holds if `stop`
  answers through the session that has the hung `check`. With the whole session stuck it was measured:
  the query ends up canceled and releases its slot, but the job keeps running at the source until the
  deadline it was given at launch. In main that case never ended. A `stop` through a new session would
  cover it (`stopSourceJob` already exists); it stays for an issue, because it raises the worst case
  before the slot is released. Estimated, not measured: from 10 s to about 22 s (10 to open, 10 to stop
  and 2 to close).
- **"Expired `start`: whoever receives the receipt late stops the job with a new session".** That runs
  in the background after the query is closed. It holds as long as the process stays alive. Without a
  resident process, whatever runs after responding is cut off, and that job keeps running at the source
  until the deadline it was given at launch.
- **The `stop` deadline.** A healthy `stop` that takes more than 10 s is now abandoned at 10 s
  (previously it was waited for in full). The warehouse connector allows itself 30 s per call. The
  request has already gone out to the source, so the effect is small.

**What remains open, and why it is not serious**

- **Without a resident process, a hung `check` holds the tasks call** until the job's deadline or until
  the platform cuts the function. This already happened in main. It hangs no user, loses nothing and
  does not run twice (measured above). Fixing it requires a per-call deadline that does not exist today
  in either the configuration or the connector contract: that is a team decision. Proposal: a deadline
  per `check` call that, when reached without a resident process, releases the call (`QuerySuspended`)
  so that the next one asks again; the job's deadline still applies.
- **`stop` through the same stuck session**, as said above.
