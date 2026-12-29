# 0073. The async driver's deadline and the change notice with everything hidden

Date: 2026-11-20. Status: accepted, reviewed.

Another pending item (two Codex findings: other changes). It touches a sensitive route
(`apps/web/src/server/query-run.ts`): it carries a review of its own.

## What was wrong

1. In a connector with `async_jobs`, `estimate`, `start` and `check` ran with the job's signal
   but without a deadline. The direct path does have it (`withinTime`, ADR 0031). A `check` that does not
   respond left the call waiting without end: the heartbeat kept renewing the take, the connection's
   slot was not released and the job's deadline cut nothing. Besides, `stop` (stopping the
   job at the source) had no deadline either: a connector that hangs in `check` may hang
   there too.
2. The schema change notice (ADR 0038) compared against the columns the published version saved
   minus those hidden by policy (ADR 0032). If all were hidden, the baseline
   was left empty, and `observeResultSchema` read that empty list as "the version saved no columns,
   there is nothing to compare with". A new column at the source, which nobody classified and therefore arrives, left
   no notice.

## Decision

**Deadline.** The driver's calls to the source (`asyncDriver`, `query-jobs.ts`) go through
`withinTime` with the time the job has left, and the error still says the whole time of
the query. Waiting stops on reaching the deadline or on canceling, whether the connector answers or not, and
the signal the call receives is activated in both cases. Nothing was added to `query-run.ts` for
this: the receipt and `stop` live in the driver, so the deadline goes there.

- `check` expired: the job at the source is asked to stop and the query fails with `timeout`.
  Canceling a hung `check` also cuts: it is stopped there and is left canceled.
- `start` expired: if the connector delivers its receipt afterwards, nobody saved it and the session already
  closed. Whoever receives it late stops it with a new session (`stopSourceJob`).
- `estimate` expired: there is no job at the source to stop.
- `stop` has its own deadline, `STOP_GRACE_MS` (10 s; `stopGraceMs` in the dependencies, only so
  that a test lowers it). **The wait for `stop` goes before releasing the slot**: in serverless what
  runs after responding is cut off, so stopping in the background would be stopping halfway.
  The cost is that, if the source does not respond on stopping, the slot is released up to 10 s after the
  deadline. If it is not managed to stop, the job goes on at the source until the deadline it was given on
  launching it (`timeoutMs`), and the slot is released all the same: the query already ended for whoever asked for it.

**Notice.** `observeResultSchema` receives what the whole version saved and the list of hidden
columns separately, and decides by itself: without saved columns it does not compare; with saved
columns it always compares, against what was saved minus the hidden, even if that is an empty list. `noteResultSchema`
(`query-run.ts`) no longer filters on its own, so no call can leave the baseline
empty by hiding.

No saved shape or its version changes: the baseline is not saved, it is built on each
run. A dataset published before this fix with everything hidden has no saved notice (it was never
compared); the first run compares it and warns only of what really changed. If it had an old
notice from when there were visible columns, that first run replaces it with what happens today,
as happens on hiding a single column.

## What is assumed and what happens if it fails

- A connector that does not look at the signal keeps running its hung call in the background after the
  deadline. Nothing is lost or corrupted: the query already ended, its slot was released, and the late
  result is discarded.
- A call cut off (serverless) halfway through `stop` leaves the job at the source until its
  own deadline. It is the same that happened before this fix.

## For the tasks that follow

- A new connector with `async_jobs` does not need to set deadlines of its own for the query to end,
  but it is worth having it look at the signal: so it stops spending as soon as the deadline is met and not when
  it finishes on its own. The connector guide (task 20) can say it.
- Whoever calls `observeResultSchema` passes the complete saved columns and the hidden ones
  separately; never the already filtered list.
- Without a resident process, a hung `check` holds the call until the job's deadline, which
  may exceed the function's maximum time. If the function is cut off, the take expires and the following
  call takes the job back (with a receipt it is not given as interrupted), which ends by its deadline.
  No deadline per call was invented: it remains open in the PR.

## Changes from the review

A review of its own (2026-11-20), in another session and from scratch. No serious findings: the
review did not change code. The minor ones were left in the review report, for an issue.

**What the review measured and holds**

- The 8 deadline tests fail with main's `query-jobs.ts`, and 3 of the 6 of the notice fail with
  main's `dataset-schema.ts` and `query-run.ts`, as the PR says. No assertion that already
  existed changed; `makeDeps` now wraps the memory connector for all the file's
  tests, and without a requested failure lets each call through as is. Removing on purpose one
  piece of the fix each time (stopping the late receipt of `start`, stopping on `check`
  expiring, the deadline of `stop`), in all three cases some test fails.
- **Two instances.** With a hung `check`, the take was expired by hand and a second call took
  the same job, before and after the deadline, with the first still alive. In both cases: a
  single query launched at the source, a single row in the history, no slot taken, and the
  job closed with `timeout`. Whoever arrives second launches nothing again: follows the same
  receipt.
- **Without a resident process.** With a 4 s deadline and a hung `check`, the tasks call was
  held for 4 s. Another job taken in the same call finished in 31 ms, and whoever asked for the
  query could look at its state in 2 ms: no request of a person waits for the driver. What
  waits is the response of the tasks call and the cleanup of expired things, which goes afterwards.
- **The notice.** With everything hidden and a new column, `added` is also left through the queue. With
  hidden and sensitive ones mixed and the source the same, nothing is left. On comparing, a hidden column
  is neither in the baseline nor in what is measured, so the comparison does not name it.
- **Who reads the notice.** A saved notice is not recalculated on changing the policy. It was measured:
  `salario` arrives, `added` is left, afterwards it is classified as hidden, and the notice keeps naming it,
  with its type, until the following run, which removes it. It already happened in main on hiding any
  column. The notice comes out only through `listDatasets` and `getDataset`, which ask for
  `query.edit`, and through the audit, which asks for `audit.view`. ADR 0032 says that whoever edits
  queries sees the names of all columns, also those of a hidden one: nobody without that
  permission receives it.

**Precisions to what this ADR says**

- **"The wait for `stop` goes before releasing the slot".** With a `check` and a `stop` hung in
  the same session, and the real `stop` deadline (10 s), it was measured: deadline of 1 s, slot released
  at 11 s. The issue's "before 5 s" holds when `stop` answers. In that case the source's
  job did not stop; the deadline it was given on launching it cuts it.
- **"Canceling a hung `check` also cuts: it is stopped there".** It holds if `stop` answers through
  the session that has the hung `check`. With the whole session stuck it was measured: the query is left
  canceled and releases its slot, but the job goes on at the source until the deadline it was given on
  launching it. In main that case never ended. A `stop` through a new session would cover it
  (`stopSourceJob` already exists); it stays for an issue, because it raises the worst case up to releasing the
  slot. Estimated, not measured: from 10 s to about 22 s (10 to open, 10 to stop and 2 to
  close).
- **"`start` expired: whoever receives it late stops it with a new session".** That runs after
  closing the query, in the background. It holds while the process stays alive. Without a resident
  process what runs after responding is cut off, and that job goes on at the source until the
  deadline it was given on launching it.
- **The `stop` deadline.** A healthy `stop` that takes more than 10 s now is no longer waited for at 10 s
  (before it was waited for whole). The warehouse connector gives itself 30 s per call. The request already left
  toward the source, so the effect is small.

**What remains open, and why it is not serious**

- **Without a resident process, a hung `check` holds the tasks call** until the job's
  deadline or until the platform cuts the function. It already happened in main. It hangs no
  person, loses nothing and does not run twice (measured above). Fixing it asks for a deadline per
  call that today does not exist in the configuration or in the connector contract: it is a team
  decision. Proposal: a deadline per `check` call that, on being met without a resident process,
  releases the call (`QuerySuspended`) so that the following one asks again; the job's
  deadline still rules.
- **`stop` through the same stuck session**, as said above.
