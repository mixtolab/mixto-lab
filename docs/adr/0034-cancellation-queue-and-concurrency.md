# 0034. Cancellation, long queries through the queue and concurrency per connection

Phase and task: F1 · 11

Date: 2026-11-18. Status: the builder's proposal, reviewed on the same day by another session with the
plan's reviewer model; what the review changed is in "Changes from the review", at the end. Task 11 of
F1. Anything marked as a proposal was not requested.

The request: canceling a query all the way to the source; running a long query through F0's queue and
asking about it by its number (the same in server mode and in serverless); and a maximum of simultaneous
queries per connection with a short queue, so that a page with twenty widgets does not exhaust the
source. It is done when a query of several minutes finishes in serverless mode and can be canceled. From
task 9 (ADR 0031): the per-connection limit settings go into `narrowLimits`.

## Decision

### Concurrency per connection

- **One slot per running query.** Table `query_slot` (migration 0021): one row per query that occupies
  the connection (`running`) or waits its turn (`waiting`). Slots are taken and released in short
  transactions, under a lock on the connection's row. No session locks, no shared memory, no
  transactions open while the source works: it works with several instances and with the connection
  intermediary in transaction mode (ADR 0017). Every row expires on its own, so a process that died does
  not leave the connection occupied: a running one expires at the query's time plus a margin; a waiting
  one, at 5 s if the waiter stops renewing it (changed in the review).
- **A short queue, in order of arrival.** A query that does not fit waits its turn, checking every 25 to
  250 ms, for up to `QUERY_QUEUE_WAIT_SECONDS` (30); with `QUERY_QUEUE_MAX` (16) waiting, the next one
  is turned away. In both cases the response is 429 `rate_limited` with `reason: "connection_busy"` and
  `cause: "queue_full" | "queue_timeout"`. A new query does not jump ahead of those waiting. Whoever
  cancels while waiting leaves with `cancelled` and gives up their turn.
- **The cap.** `QUERY_MAX_CONCURRENT` (4) is the installation's ceiling; each connection can lower it
  (`connection.query_max_concurrent`), never raise it. Time spent waiting in the queue does not count
  toward the query's time: that starts once it has a slot.
- **Where it goes in the engine.** It is step 7, right before opening the session. What comes from the
  cache (task 10) does not go through here.

### Per-connection limits

- Five integer columns (1 or more), empty by default, on `connection`: rows, seconds, result megabytes,
  gigabytes read and simultaneous queries. Columns rather than a document, so they do not fall under
  document schema versions (ADR 0005).
- They go in through `narrowLimits(techo, conexión, petición)`: the lower of each. A connection set
  higher than the installation stays at the ceiling.
- The connection's time applies to queries that wait for the response; background ones have their own
  (below).
- They are changed through `PATCH /api/w/[slug]/connections/[id]` with `queryLimits` (`null` removes
  one) and through a new section of the connection screen. Changes are recorded in the connection's
  audit.

### Long queries through the queue

- **Three routes.** `POST /api/w/[slug]/queries/jobs` (same body as `queries/run`; answers 202 with the
  number), `GET .../queries/jobs/[jobId]` (status and, if it finished well, the result) and
  `POST .../queries/jobs/[jobId]/cancel`. `queries/run` stays the same: it waits for the response inside
  the request and its maximum time is `QUERY_TIMEOUT_SECONDS`.
- **Checks happen at submission.** Permission (`query.edit`), parameters and the read-only filter run
  when it is submitted, with the same steps 1 to 4 of an execution (`prepareRun`): an invalid request
  returns its error right then. What is saved is what is already resolved (the dataset version that was
  checked, not the one published when its turn comes in the queue).
- **A single execution, a single number.** The job's number is also that of its row in `query_run`
  (`runId`). The execution is `runQuery`, the same path as always: the history is written once, with the
  duration across all calls.
- **Table `query_job`.** State shared between instances: `queued`, `running`, `succeeded`, `failed`,
  `cancelled`; who took it and until when (`lease_until`); `run_after`; the slot it occupies; the
  source's receipt; the cancel mark; when it is cut off for time (`deadline_at`); where the result was
  left and when it expires.
- **The queue is driven by the task entry point.** Each call to `/api/internal/tick` (ADR 0012) runs,
  alongside the installation's tasks and without either waiting for the other, whatever `runQueryJobs`
  takes: pending work, with `FOR UPDATE SKIP LOCKED` and an expiring lease. Two instances do not take
  the same one. The `job` table is not used: there each task has one open run at a time and a fixed
  five-minute cap, and a long query is one row per request.
- **In server mode, without waiting for the call.** The process stays alive after answering:
  `kickQueryJobs` takes what was just submitted right away (at most eight at a time per process). In
  serverless, whatever runs after answering gets cut off, so this is not done: it starts on the
  scheduler's next call (ADR 0017).
- **Two paths, depending on what the source can do:**
  1. **With `async_jobs`** (ADR 0022). One call launches the query (`start`) and saves the receipt; each
     following call asks (`check`), and the one that sees it finished collects the result (`collect`)
     with the same walk of limits and normalization as `executeQuery`, which is reused as is by giving
     it an `execute` that calls `collect`. No call lasts more than a few seconds: it finishes in
     serverless whatever the maximum time per function. If the process stays alive, it waits in the same
     process. Canceling is `stop`.
  2. **Without `async_jobs`** (Postgres, for example). The call that takes it runs it in full. **The
     query cannot outlast that call**: in serverless, the platform's maximum time per function applies
     (ADR 0017). A function that is cut off leaves the query failed as interrupted (`abandoned`), and it
     is not relaunched automatically: that would run twice something the source may still be running.
     Each call takes a single full query (`WHOLE_RUNS_PER_TICK`).
- **A long query's chain of times.** The ceiling is `QUERY_JOB_TIMEOUT_SECONDS` (900), which a request
  can lower with `limits.timeoutMs`; the clock runs from when it gets a slot on the connection, not from
  when it was requested. The slot expires at that time plus 30 s and a margin; the lease lasts one
  minute, and whoever runs the query renews it while alive (changed in the review). The scheduler
  (`deploy/scheduler.mjs`) waits 330 s per call by default: for longer queries, `TICK_TIMEOUT_SECONDS`
  has to be raised.
- **If the connection has no free slot**, the query goes back to the queue with its turn (retried in 3
  s) instead of waiting inside the call; if it exceeds its maximum time while waiting, it fails with
  `rate_limited`.

### Cancellation

- **Of a request that is waiting** (`queries/run`): closing the tab or cutting the request fires the
  signal, which reaches the source where the connector declares `cancel` (that already existed, ADR 0031
  and 0026). The editor adds a Cancel button that cuts the request. It is recorded as `cancelled` in the
  history. There is a walkthrough that checks it against a real Postgres: the query stops appearing in
  `pg_stat_activity`.
- **Of a long query:** the cancel route closes on the spot anything that had not started; on something
  running, it leaves a mark (`cancel_requested_at`) and brings `run_after` forward. Whoever is running
  it checks the mark every second (`CANCEL_POLL_MS`) and fires the signal: it stops it at the source
  (with `cancel`) or calls `stop` (with `async_jobs`, on the next call). It works even if it comes from
  another instance, because the only thing shared is the row.
- **What remains.** `cancelled` in `query_job` and in `query_run`, the slot released, the receipt
  deleted.

### What is saved, and who sees it

- **The submitted query is sealed** with the secrets box (context `query-job/<espacio>/<número>`)
  because it contains the parameter values, which ADR 0031 does not allow to be saved in the clear. It
  is deleted (empty column, with a database rule that requires it) as soon as the query finishes,
  however it finishes. It carries its version (`request_version`); an instance that does not know it
  does not take it.
- **The result** is left in the file store (`query-jobs/<espacio>/<número>.json`, with its version)
  rather than the database, and expires after `QUERY_JOB_RESULT_HOURS` (24); each task call deletes what
  has expired, and every ten minutes the orphan files (a deleted connection takes its rows with it).
  Until it expires it can be requested as many times as needed.
- **Only whoever submitted it** sees the status and the result and can cancel, and only while they can
  still run queries (`query.edit`): results depend on each person's context variables. For anyone
  else, 404.
- **It is authorized again when it runs**: if the requester is no longer a member or can no longer run
  queries, the query fails with `forbidden` without touching the source (and, since it did not pass
  authorization, without a row in the history).
- **The history (ADR 0031, step 9).** Every submitted query that passed authorization leaves its row in
  `query_run`, with the job's number: the one that runs (`runQuery`) and also the one closed without
  running properly, because it was left interrupted (`abandoned`) or waited too long for a slot
  (`rate_limited`); these two have no dataset or fingerprint, which the saved query no longer holds. The
  only ones that leave no row are those canceled before they started running: they never ran.
- **A query is closed only once.** The close only holds if the query is still running: a call that had
  already overrun its lease, and that another call gave up on as interrupted, does not rewrite it as
  successful (and deletes the result it managed to save).
- A source error is kept in the row as an editor receives it (with the original message), and only
  whoever submitted it sees it.

## Proposals (not requested)

- The two tables (`query_job`, `query_slot`) and the five columns on `connection`.
- `QUERY_MAX_CONCURRENT` (4), `QUERY_QUEUE_MAX` (16), `QUERY_QUEUE_WAIT_SECONDS` (30),
  `QUERY_JOB_TIMEOUT_SECONDS` (900) and `QUERY_JOB_RESULT_HOURS` (24), and 429 for a full queue.
- The `queries/jobs` routes, and `queries/run` not moving to the background on its own: the requester
  chooses. The editor offers "Run in the background" and its timeout message suggests it.
- Putting the result in the file store and letting only the requester see it.
- Not relaunching an interrupted query (instead of retrying).
- The editor's Cancel and "Run in the background" buttons, and the limits section of the connection
  screen.
- In CI, the walkthrough job adds the test S3 service, and a third walkthrough installation runs in
  serverless mode (only if `TEST_S3_*` is set).

## What it costs

- **A long query against a source without `async_jobs` in serverless occupies a whole task call.** The
  scheduler in `deploy/scheduler.mjs` leaves four calls in flight: with four of these, a fifth query and
  the heartbeat wait. There is no fix unless the source knows how to launch jobs or there is a separate
  execution route with its own time limit.
- Each new task call (in serverless, every one) lists the results store once to look for orphan files;
  there are few and they expire in 24 hours.
- Waiting for a turn checks the database every 25 to 250 ms for each waiting query. With a short queue
  that is little; the load test (task 24) measures it.
- With the task queue, a query submitted in serverless waits up to the scheduler's period before
  starting (20 s with the one in `deploy/`, a minute with the platform's).
- Canceling a long query takes up to a second to reach whoever runs it, and on a source with
  `async_jobs` in serverless, until the next call.
- There is no limit on long queries per person: task 24 adds it.

## What it changes in the engine, for merging with tasks 10 and 25

Each point is contained so that conflicts stay small:

- `packages/query/src/execute.ts`: only `limitError` is exported. Nothing else changes.
- `apps/web/src/server/query-run.ts`:
  - steps 1 to 4 move out of `runQuery` into `authorize` and `prepareRun` (plus `checkRunRequest`, used
    when submitting a long query). **Task 25 (data access) must put its part inside `prepareRun`**, so
    that it applies equally to direct runs and queued ones. The queue's authorization goes through
    `authorize` again at run time.
  - step 7 (open the session and run) is wrapped by the connection slot and by `request.driver`, which
    replaces `executeQuery` when the caller asks for it (this is how a source with `async_jobs` runs).
    **Task 10 (cache) goes after `prepareRun` and before taking the slot**: what comes from the cache
    does not occupy a connection. The shared wait for an identical key (step 5) also goes before, so
    that whoever waits does not hold a slot.
  - `QueryRunDeps` adds `concurrency`; `QueryRunRequest` adds `runId`, `slot`, `background`, `priorMs`
    and `driver`; `QueryRunTarget` adds `stored`.
- `apps/web/src/server/tick.ts`: the call also runs `runQueryJobs`.
- `packages/db`: migration **0014**. The journal (`_journal.json`) requires `idx` to be the position and
  dates to increase: when merging with migrations 0012 and 0013 of the other tasks, they have to be left
  in that order and mine regenerated if needed (`pnpm db:drift` warns about it). It is also added to
  `F1_TABLES` and to the foreign key test in `schema.test.ts`.

## For the tasks that follow

- **10 (cache):** as said above. For a long query the cache is checked inside `runQuery` as usual, at
  run time; optionally it could also be checked at submission in order to answer right away.
  `from_cache` in the history and `origin: "cache"` in the result already exist.
- **19 (retention, audit):** each task call deletes `query_job` rows and their files when they expire;
  `query_run` stays under its 90-day retention. Canceling a long query is recorded in the log
  (`query.job.cancel_requested`), not in the audit: the task decides.
- **24 (load, per-person limit):** measure twenty requests to a connection with a cap of 4 (queue, 429,
  waiting times), the cost of checking slots in the database, and how many long queries fit in the
  scheduler before starving the heartbeat. A cap on long queries per person and per space is missing.
- **25 (data access):** `prepareRun`, above. The saved query is the already resolved one, but without
  row filters: the worker builds it again on behalf of whoever submitted it.
- **20 (connector guide):** a source that wants long queries in serverless without tying up a call
  declares `async_jobs`; the guide says so. The conformance suite already tests its four methods.
- **F2 (pages):** `origin: "page"` is already in `query_job`. Pages do not submit long queries today; if
  they do, the status route uses whoever submitted, not whoever is viewing.

## How it is tested

- `apps/web/src/server/query-slots.test.ts` (9), with the real database and two connections to it acting
  as two instances: the cap, the order of arrival, the full queue, the waiting time, canceling while
  waiting, an expired slot and 24 requests at once without exceeding the cap.
- `apps/web/src/server/query-jobs.test.ts` (22): each task call builds its dependencies from scratch,
  like a serverless function; what carries over from one to the next is the database and the source. A
  source with `async_jobs` that finishes after four calls; canceling halfway (with `stop` at the
  source); maximum time; one that runs in full; canceling from another instance; a call that is cut off;
  a full connection; two instances at once; who sees what; losing the permission; an unknown version;
  expired items; a source error. The saved query contains neither the text nor the values.
- `query-run.test.ts` (+6): the connection's limits and their caps, the time, concurrency with cap 1,
  the full queue in the history, canceling while waiting and the slot of a failing query.
- `connections.test.ts` (+1), `dataset-client.test.ts` (+5) and the language keys test.
- Walkthroughs (against a real Postgres, with the real connector): `consultas-largas.spec.ts` (cutting
  the request stops the query at the source; submitting, polling and canceling a long one; cap 1 serves
  one at a time), `consultas-largas-editor.spec.ts` (the editor's two buttons) and
  `consultas-largas-serverless.spec.ts` (the app with `RUN_MODE=serverless` and files in S3: the query
  waits for the task call, finishes inside it and is canceled from another request). The several-minute
  measurement is in the F1 log.

## Changes from the review (2026-11-18)

Another session reviewed the task from scratch, against the done condition, ADRs 0012, 0016, 0017, 0022,
0026 and 0031 and the whole diff. The tests and the repository's checks passed, as did the serverless
walkthrough. What follows was found by looking for races, expiring leases, queries left running at the
source and calls cut off halfway. Each point was checked with a test that failed before the fix and
passes after. There are two exceptions, noted where they occur: suspending over a closed query and
canceling while estimating.

**The done condition, now demonstrated.** Before, nothing proved that the queued query lasted longer
than a request allows: the serverless walkthrough ran a 6 s query with the default request time (30 s).
Now:

- `query-jobs.test.ts`: with a request time of 300 ms, the same query through `queries/run` fails on
  time and through the queue finishes well.
- `consultas-largas-serverless.spec.ts`: the walkthroughs' serverless installation runs with
  `QUERY_TIMEOUT_SECONDS=3`. The 6 s query through `queries/run` fails on time (and stops running at the
  source); through the queue it finishes inside the task call.
- The code was broken on purpose to see the tests fail. With long queries using the request time, the
  unit test fails. With the queue running after answering in serverless and not checking the cancel
  mark, the two serverless walkthroughs fail.

**Serious, fixed:**

- **A cut-off call left the query "running" for up to fifteen minutes.** The lease lasted
  `QUERY_JOB_TIMEOUT_SECONDS` plus 30 s, even if the query asked for two minutes. Meanwhile nobody read
  the cancel mark, the status said `running` and the slot on the connection stayed taken just as long.
  Now:
  - the lease lasts one minute (`HEARTBEAT_LEASE_MS`), and whoever runs the query renews it in the same
    pass that checks the cancel mark;
  - a cut-off call is marked `abandoned` within a minute at most;
  - the slot lasts as long as the query can last at the source (its own time, not the ceiling), plus the
    margin.

  When it is given up as interrupted, the slot is **not** released. It stays until the end of the
  query's time plus the margin, because the source may still be running it: Postgres only stops it
  through `statement_timeout`. Releasing it earlier would let through more queries than the cap.
- **A waiter that died jammed the connection's queue.** Its waiting row expired after
  `QUERY_QUEUE_WAIT_SECONDS` plus 10 s (40 s). Since nobody jumps ahead, those arriving behind waited or
  got 429 with the connection free. Also, a waiter that found its row deleted got `queue_full`. Now the
  turn expires after 5 s if not renewed (`WAITING_TTL_MS`; the waiter renews it on each pass), and
  whoever lost their row rejoins the queue.
- **A database error after taking the slot left it taken.** If something failed between taking the slot
  and handing the query to the engine (setting the time, looking up the requester), the exception
  escaped from `work`. The slot stayed occupied until it expired, and the query stayed `running` until
  the lease expired. Now all of that is inside the same `try`: the query is closed as `internal` with
  `reason: "start_failed"`, leaves its row in the history and the slot is released.
- **Two calls collecting the same job left the query without a result.** With a source with
  `async_jobs`, if the lease expired while one call was collecting, another could collect it too. Both
  wrote the same file, only one closed, and the other deleted the file on losing the close: the query
  was left `succeeded` and the result answered 404. Now the loser only deletes its file if it is not the
  one recorded in the row. No connector today declares `async_jobs`; the test uses the fake source.

**Minor, fixed:**

- A query canceled before taking a slot (with the signal already fired) was recorded as an `internal`
  failure instead of `cancelled`. In `main` it came out as canceled; it does again. The same for
  canceling while a source with `async_jobs` is estimating. This last case has no test of its own: the
  fake source does not allow canceling halfway through an estimate. It is the same one-line change as
  for the already-fired signal, which does have one.
- A long query's result could be read for 24 h even if its requester had lost `query.edit`. Now status
  and result check the permission again: without it, 404.
- The queue looked at the first `2 × tope` pending queries in order. With twenty or more full queries
  waiting (one is taken per call), those from sources with `async_jobs` were never taken. Now they are
  looked up separately: full ones up to their cap, and the others in what is left.
- A query that another call had already closed, or whose row was deleted along with its connection, kept
  running at the source until it finished. Now the pass that checks the cancel mark also stops it if the
  row is no longer `running`.
- Going back to the queue (without a slot), suspending (source with `async_jobs`) and saving the
  source's receipt now require the query to still be `running`. Before, a query that another call had
  given up as interrupted went back to `queued` and was run again. And if the source launched the job
  for an already closed query, that job was left running with nobody to stop it. Now the query is not
  reopened, and the job is stopped at the source. Both have a test. Suspending over a closed query had
  no visible effect: it only touched the lease, not the status. Its guard is purely defensive and has no
  test.
- The editor kept polling a long query every few seconds after the user left it. Now, on leaving, it
  stops polling (`signal` in `runInBackground`) and the long query stays in the queue. A query waiting
  for a response (`queries/run`) is cut on leaving, and with it the query at the source, as if Cancel
  had been pressed.

**Noted, without change:**

- **A connection's time does not limit long queries.** `connection.query_timeout_seconds` only applies
  to those that wait for a response. Someone who lowers a connection's time to protect the source cannot
  limit long ones: their cap is the installation's. Proposal of the review: a sixth column
  (`query_job_timeout_seconds`), or have today's apply to both. It touches migration 0014.
- **Long queries do not enter the connection's short queue.** Without a slot, they retry after 3 s,
  while those waiting for a response do line up: with constant direct traffic, a long one can wait up to
  its maximum time and fail with `rate_limited`. Task 24 measures it.
- **A full query occupies a task call** (already in "What it costs"). The scheduler leaves four in
  flight, and `TICK_TIMEOUT_SECONDS` (330) is less than `QUERY_JOB_TIMEOUT_SECONDS` (900). Task 24.
- **A job launched at the source can be orphaned.** It happens if a query with a receipt fails outside
  its source path: for example, if its requester loses the permission between two calls. It is closed
  without calling `stop`, and the source runs it until its own time limit. No connector today declares
  `async_jobs`.
- **Schema versions outside the registry.** The saved query (`request_version`) and the result file
  (`schemaVersion`) carry their version, but do not go through ADR 0005's document registry. It is the
  same case as the connections' `settingsVersion`. It stays as an exception; changing either of the two
  still requires its conversion with a test.
- **`query_slot` has no `workspace_id`.** It hangs from the connection, which does have it, and is
  deleted with it. It is an exception to the rule that every row of a space carries it.
- **`apps/web/.env.example`** is still missing the five new variables. The builder could not write it
  and the review did not try; they still have to be added.
- **The cost of the renewed lease.** If the app's database stops answering for more than a minute,
  whoever is running a long query cannot renew its lease. The next call that checks gives it up as
  interrupted, and whoever was running it stops it at the source on seeing it is no longer `running`.
  Before, the query would have survived that outage. This was accepted in exchange for detecting a dead
  call within a minute.
- Every `GET` of a query's status looks across the whole table for interrupted ones. There are few rows,
  but it is one query per poll from the editor; task 24 measures it.
- The order of arrival between instances comes from each row's number (uuidv7, with each instance's
  clock): with clocks out of sync it is approximate.

**Expected conflicts with task 25 (data access)**, for whoever merges the branches:

- Task 25 changes the body of `runQuery`, which here was split into `authorize` and `prepareRun`. The
  access decision and the fingerprint (`queryFingerprint`) have to go inside `prepareRun`, so that they
  apply to the queue too.
- `StoredTarget` does not say whether the saved query is the published version or the draft (only
  `version === null` for the draft). Task 25 decides by
  `target.kind === "dataset" && source === "published"`: a saved query would count as free SQL. Adding
  that field forces raising `QUERY_JOB_REQUEST_VERSION`, with its conversion.
- `DriverInput` does not carry the access, so `asyncDriver`'s own `executeQuery` would not filter.
- `storedResultSchema`, `runResultSchema` and `jobViewSchema` (in `query-api.ts`) are strict and reject
  a `masked` field: adding it forces raising the result's version.
- A saved result survives a policy change for 24 h, and the status does not decide access again, only
  the permission.
- The changes to `answerError` and `canSeeSource` change the error that ends up saved on the query.
- Migrations 0012 (task 25) and 0014 (this one) clash on the journal's `idx` and on `MIGRATION_COUNT`.
- Both touch `queries/run/route.ts`, `dataset-client.ts`, `dataset-api.ts` and the message files.

**New tests from the review:**

- `query-slots.test.ts`, +2: a waiter that died does not jam the queue; whoever lost their row rejoins
  it.
- `query-jobs.test.ts`, +10:
  - the done condition;
  - the renewed lease and the slot bounded to the query's time;
  - an interrupted query's slot staying until its time is up;
  - the database error after taking the slot;
  - queries from sources with `async_jobs` behind twenty-five full ones;
  - the double collection;
  - the permission lost before reading the result;
  - the row deleted while it runs;
  - going back to the queue without reopening a closed query;
  - the job launched at the source for a closed query, which is stopped.

  Also, the test of "a live call that overran its lease" now checks that the query is stopped at the
  source.
- `query-run.test.ts`, +1: an already-fired signal is recorded as `cancelled`.
- `dataset-client.test.ts`, +1: no longer watching a long query stops the polling.
- `consultas-largas-serverless.spec.ts`: the direct query fails on time and the same one through the
  queue finishes.

## Integration with the access contract (2026-11-18)

When this branch was merged with `main`, which brings the data access contract (task 25, ADR 0032), the
queue had to apply the contract just like the direct path. Before the fix, through the queue: a saved
query ran as free SQL, the hidden column arrived, someone with limited scope could submit free SQL, a
saved result was delivered even after the rule had changed, a job-launching source received a row cap
that cut before filtering, and the source's message was saved even with a policy involved.

The new tests are in `query-jobs-access.test.ts` (39). The first 37 were written before the fix, and 33
failed without it; many for the same single cause, the saved query running as free SQL. The other four
already passed: losing full access between submitting and running (two, because the merge already
decided at run time), the control without a policy, and the query saved in format 1, which the database
already read as free SQL. The last two (losing the permission to see sensitive data, on each path) were
added later. To see which test guards each defense, twelve were removed one at a time, and each made at
least one test fail; the last two fail without the fingerprint comparison.

**What changed, and why:**

- **The decision goes in `prepareRun`** (`decideRunAccess`), with the fingerprint (`queryFingerprint`)
  that carries it. For a dataset's published version its policy decides; otherwise it is free SQL and
  requires seeing the whole connection. Since submitting (`checkRunRequest`) and running (`runQuery`)
  both go through there, the queue decides twice: at submission it rejects whoever cannot, and records
  the attempt's row in the history, like the direct path; at run time it decides again for the requester
  as they are today.
- **The saved query says whether it is the published one.** `StoredTarget.dataset` adds `source` and
  `published` (the version and its columns). `QUERY_JOB_REQUEST_VERSION` becomes 2, and format 1 is read
  as a draft, that is, free SQL: the most restrictive. With `published` saved, the warning that the
  source changed (`noteResultSchema`) also runs through the queue; before, it did not.
- **A dataset deleted between submitting and running does not run without its policy.** The policy goes
  with the dataset, and the decision would come out empty. After deciding, it is checked that the
  dataset is still there; if not, `not_found`. This applies to the direct path too.
- **The engine is the only thing that runs.** `QueryDriver` no longer returns rows: it returns the
  session to collect from (`DrivenSession`). `asyncDriver` launches, polls and builds that session, and
  `runQuery` makes a single call to `executeQuery`, with the decision. At launch it asks the source for
  the same cap the engine would (`sourceRowLimit`, from `@mixto/query`): no cap if there is a row
  filter. So `execute.ts` no longer exports only `limitError`: it also exports `sourceRowLimit`. The
  single-door test (`connection-boundary.test.ts`) adds the queue to the callers of `runQuery` and names
  its exception: `start` and `collect` through `.call`.
- **The saved result carries the decision it was built with.** `QUERY_JOB_RESULT_VERSION` becomes 2:
  columns accept `masked` and the result carries `access`. That is the dataset with an HMAC of the
  decision (`accessKey`), or the connection if it was free SQL. When it is read, `getQueryJob` asks
  `sameAccessToday`. If the rule changed (the requester's values, their permission to see sensitive
  data, the policy, a dataset that gets one) or, for free SQL, they no longer see the whole connection,
  it answers 409 `conflict` with `reason: "access_changed"` and does not deliver what was saved (ADR
  0032, "For the tasks that follow", task 11; see "Review of the integration"). The editor shows it with
  its own text, in es and en. Format 1 is read as free SQL on its connection: with no policies on it, it
  is delivered to the requester as before; with policies, only if they see the whole connection.
- **The source's message.** With a policy involved, the queue does not save it in the long query's row
  (`canSeeSource` is false with `background && governed`). The history and the log already left it out
  (`record`). Without a policy it is saved in full, as before.
- **Migration.** This branch's 0014 ended up as `0021_query_jobs` (idx 16, after 0020), regenerated with
  drizzle-kit and with the same SQL. `MIGRATION_COUNT` becomes 17.
- **Task 11 tests affected by the new version:** in `query-jobs.test.ts`, the saved query's version is
  read from `QUERY_JOB_REQUEST_VERSION` (before, a hard-coded 1), and the unknown version is that one
  plus one (before, 2, which is now the known one). In task 25's tests, the dependencies add
  `concurrency`, which the type requires.
- **Two changes in the queue's behavior that no rule asked for:** a dataset deleted between submitting
  and running now fails with `not_found` (before, the saved query ran), and the warning that the source
  changed now also runs through the queue.

**What could not be met through the queue** (noted, without change):

- **Someone who sees the whole connection does not get the source's message through the queue** when
  there is a policy: what the queue delivers is what was saved, and the message is not saved. They have
  to run again on the direct path to read it.
- **A job-launching source builds the whole result on its side.** The row filter is applied by the
  engine when collecting. With a filter, there is no row cap at launch (only time and bytes read), and
  the unfiltered result stays in the source until it is stopped or expires. On the direct path the
  engine stops reading once it has gathered the visible rows; here the source already computed it.
- **If the rule changes between launching and collecting**, the query collects with the decision of the
  collecting call, but the source already received the cap of the earlier decision. Going from seeing
  everything to a filter can leave the result short without marking it truncated. It never delivers
  more: the filter and columns are today's.
- **The status of a query that did not finish well** (queued, running, failed) is re-authorized with the
  permission, not with the access decision. It carries no rows, and its error does not carry the
  source's message when there is a policy.
- **More cases of orphan jobs at the source** (changed in the integration review: they are now stopped).
  If the requester loses access between launch and collection, or the dataset is deleted, the query is
  closed with `forbidden` or `not_found` without calling `stop`, and the source keeps running it until
  its own time limit. It is not collected, so nothing leaks, but the warehouse charges per read. It
  widens the case the review had already noted ("A job launched at the source can be orphaned"), which
  said no connector declared `async_jobs`: the warehouse now does.

**Task 15's warehouse**, which arrived in `main` during this integration, is the first real source with
`async_jobs`: the queue drives it with `asyncDriver`. Its `start` does not pass the row cap to the
source (only bytes and time), and `collect` reads with the engine's limits: the short result from a rule
change between launch and collection does not happen with it. The queue's tests use the test source
(`memory-sql`); there is no test of the queue against the simulated warehouse.

## Review of the integration (2026-11-18)

Another session, with the plan's reviewer model, reviewed cold the intersection of the queue with the
access contract (ADR 0032): the code of the latest commits, not just this document. It looked for a
queued query that delivers to someone a row or column they must not see, or leaves data that is not
theirs in the long query's row, the history, the logs or the saved result.

**No path was found by which a row or a column value reaches someone who must not see it.** There is a
single call to `executeQuery`, and the decision it reads with is that of the collecting call. What
changed, each with its test seen failing before the fix:

**Serious:** none.

**Minor, fixed:**

- **The saved result of a deleted dataset was delivered again.** The decision for a dataset that no
  longer exists comes out empty, the same as for one that never had a policy. A result built when the
  dataset had no policy stopped being delivered when one was added (409), and was delivered again when
  the dataset was deleted, because deleting takes the policy with it. Now `sameAccessToday` requires the
  dataset to still exist, as `decideRunAccess` already did at run time. The cost is that the result of a
  deleted dataset can no longer be read even if it never had a policy.
- **The job left ownerless at the source is now stopped.** If the requester lost the permission or
  access between launch and collection, or the dataset was deleted, the query was closed without calling
  `stop` and the source kept running it until its own time limit. The same if it was canceled while the
  collecting call was opening the session (this case was read in the code and has no test of its own;
  the other three do). Task 15's warehouse charges per read. Now `work` calls `stopSourceJob` (in
  `query-run.ts`, which is what opens sessions) when the query is closed without having reached whoever
  drives its source. It reads and delivers nothing, so it carries no access decision. This replaces what
  "A job launched at the source can be orphaned" and "More cases of orphan jobs at the source" said.
- **The single-door test let the queue run on its own.** The exception added for the queue accepted
  `execute` and `read` through `.call`, not only `start` and `collect`, and nothing checked that the
  queue did not read the cursor it collects. This was checked by changing the code: with the queue
  calling `execute.call(session, …)`, or reading `collect`'s cursor itself and logging the rows,
  `connection-boundary.test.ts` passed; in the second case all 47 tests passed. Now:
  - the exception holds only for `start` and `collect`, also through `.apply` and `.bind`;
  - nobody in the app takes `execute` or `read` out of a session, and a cursor (`.next(`) is read only
    by those on a new list, `CURSOR_READERS`, empty today. Task 17 (file upload, not yet merged) reads
    cursors in `server/files.ts`: when merged it will fail on purpose, and it gets added to that list
    with its test, as already happens with those that open sessions;
  - in the queue, `collect` appears exactly three times, and its call is the `execute` of the session
    the engine receives.
- **A hidden column triggered the warning that the source had changed.** The warning
  (`noteResultSchema`) compares the columns saved by the published version with those of the result, and
  a hidden one reaches nobody who reads the dataset. Every execution of a dataset with a hidden column
  marked it as removed by the source. This already happened in `main` on the direct path, and the
  integration carried it to the queue too. Now hidden columns are not compared, and a real change in
  another column is still flagged. It is not a leak: the warning carries column names, not values.
- **"ADR 0032, rule 7" does not exist.** The code and this document cited that rule for not delivering
  what was saved when the rule changes. ADR 0032 has six rules and three cache ones. What it does say,
  in "For the tasks that follow", task 11, is: "Its result belongs to that access key: whoever collects
  it goes through the same decision". The citations now point there. ADR 0032 was not touched.

**Missing tests**, with no code change (they passed as soon as they were written):

- **What changes between launching the job and collecting it.** The 39 tests changed the rule before the
  first task call or after saving the result, never in between. Now, with the job already launched at
  the source: different values, no value, losing the permission to see sensitive data, a policy that
  arrives and one that stops matching. In each case what is collected is what the direct path would give
  today, what is saved in the store does not include the earlier data, and the source ran a single job.
- **The source's message when it fails on polling or collecting.** The existing test only made the
  source fail at launch. Now also on `check` and on `collect`, with a dataset that has a policy and with
  free SQL on the connection of the job-launching source.
- **A query that succeeds leaves no values** in the long query's row, the history or the log.

**Defenses removed one at a time** (23 code changes, none kept in the repo), each with at least one
failing test: free SQL without requiring the whole connection; not checking that the dataset still
exists, at run time and at delivery; saving without the dataset's decision; the usual row cap at launch
with a filter; not asking whether the rule changed, and each branch of that question separately (free
SQL, fingerprint, only if what was saved had a policy, only if there is one today); format 1 of the
query read as published; format 1 of the result read as a dataset without a policy; the rejected attempt
without its row in the history; the source's message in the long query's row, in the history and in the
log; the engine without the decision when the queue drives it; the `masked` mark; deciding at delivery
with the request's actor without reading it again; not stopping the ownerless job; and the three changes
to the queue from the single-door test. Two more changes (the error that comes out with the original
inside, and the internal failure logged in full) are not seen by any queue test: the queue does not
record the error's cause, and its tests do not provoke an internal failure. Task 25's tests
(`data-access.test.ts`) guard them, and they fail with each one.

**`sourceRowLimit`: acceptable, not serious.** Having no row cap when there is a filter is what ADR 0032
already requires on the direct path. For the warehouse it does not change what is charged: its `start`
and its `execute` launch the same job and neither passes the row cap to the source, which always builds
the whole result. What is charged is bounded by the prior dry run and the byte cap that travels to the
source, the same on both paths. Nor does it take the app down: the engine reads in batches (the
warehouse delivers pages of at most 10,000 rows), discards what does not pass the door and keeps only
the visible rows, up to the row and size cap; the query's time bounds it. A future source that does
honor the row cap at launch builds more with a filter: its connector trims it itself, as ADR 0032
already says.

**Noted, without change:**

- **Collecting with a row filter may not fit in one call.** With a filter, the collecting call reads the
  whole result from the source. In serverless, if the function is cut off there, the query is not left
  interrupted (it has a receipt): another call collects it again from the start, until its time runs out
  and it fails on time. It does not deliver more, but "no call lasts more than a few seconds" does not
  hold for that case. Read in the code, without a test. For task 24.
- **Publishing another version does not invalidate what was saved.** The fingerprint that goes with the
  result carries the dataset and the decision, not the version. If someone publishes a new version to
  remove a column, whoever had already submitted the previous one can read its result for up to 24
  hours. It is not a rule change (ADR 0032 protects against readers, not against writers), but its cache
  rule 1 does ask for the version in the key. Proposal: add the published version to the fingerprint.
  The team decides.
- **A result that is no longer delivered stays in the store** until it expires. Nobody reads it through
  the app, and if the rule goes back to what it was, it is delivered again.
- **Canceling does not check the permission again.** Someone who lost `query.edit` can still cancel
  their own query and see its status and error, without the result. This was left on purpose: canceling
  stops a cost.
- **The saved error of a query without a policy** carries the source's message, and it is still shown to
  its requester even if a policy arrives later. It is what they already received when running.
- **Jobs are left ownerless** if the source does not answer when polled (the query is closed with that
  error and the job is not stopped), if the session cannot be opened to stop it, or if the source
  rejects the cancellation: it is recorded in the log (`query.job.stop_failed`), with the error class.
- **A call to the source that does not answer is not cut off by the query's time.** Whoever drives a
  job-launching source checks the time between calls (`check`, `start`), not during them. The automatic
  review of another change pointed it out. The connection slot expires on its own, so it does not jam
  forever, and the warehouse sets its own deadline on each request. It does not affect access; it is
  left for task 20 (connector guide) or 24.
- **There is no test of the queue against the simulated warehouse**, as the integration already said.

**Checked**, without cache: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`,
`pnpm check:agnostic` and `node scripts/check-migrations.mjs`. Migration `0021_query_jobs` was applied
twice to an empty database (17 migrations, the two tables and the five columns), and to a database with
the 16 from `main`, which applies it and stays the same on a second run. The 32 walkthroughs, with the
turn, none skipped. The test counts are in the F1 log.

## The allocation lock (fix, 2026-11-22)

Status: in main, not reviewed. It was found by its own review (minor items 1 and 2 of its report). Level
N3, no migration. It touches `query-slots.ts` and `query-jobs.ts`; it does not touch `query-run*.ts`, or
the signature of `acquireSlot`, or the error the engine sees.

### What was happening

1. **Slot allocation stalled behind any open transaction that pointed at the connection.** Each step
   locked the connection's row with `for update`, which waits for the `for key share` that any insert
   into a table pointing at the connection takes through the foreign key (`dataset`, `materialization`,
   `file_upload`, `catalog_snapshot`, the secrets, `query_slot`). The wait was inside the transaction:
   neither `maxWaitMs` nor the signal cut it. Measured in another change: `acquireSlot` with
   `maxWaitMs: 200` was still blocked at 1.5 s.
2. **Closing the query and releasing its slot were two writes.** A process that died between the two
   left the query closed and the slot ownerless until it expired.

### Which lock is taken, and why

- **`for no key update` on the connection's row.** Two allocation steps still exclude each other (this
  lock conflicts with itself), which is what keeps the cap: each step counts the running slots with the
  lock already taken, and the database, under `read committed`, shows it what the previous step
  committed. But it no longer conflicts with the `for key share` of inserts pointing at the connection.
  The cap tests (the one in `query-slots.test.ts` and the two in `query-jobs.test.ts`) go red if this
  lock is removed: this was checked by removing it.
- **What does still conflict** is whatever changes or deletes the connection's row (an `update`, a
  `delete`, another transaction's `for update`). A slow one no longer leaves the queue hanging: see the
  deadline.
- **Why not an advisory lock** (`pg_advisory_xact_lock`). The key would have to come from a hash of the
  connection's number, which can collide: two connections would wait for each other for no reason, with
  no way to tell it apart from a real conflict. The session-level one (`pg_advisory_lock`) does not work
  with the connection intermediary in transaction mode (ADR 0017). Nor does it protect against the
  connection being deleted during allocation, which the row does. The row is already the resource being
  allocated; no other key is needed.
- **Why not `for share` or `for key share`**: they do not exclude each other, and the cap would be
  exceeded.

### The deadline: stretches of 250 ms

The whole step runs with a `lock_timeout` local to its transaction
(`set_config('lock_timeout', …, true)` as the first statement), so every lock in the step, not only the
row one (the `delete` of expired entries hitting a locked `query_slot` row, or the foreign key check on
insert), has a deadline. The deadline is not all that is left of `maxWaitMs` but a stretch,
`LOCK_WAIT_MS` (250 ms), or less if less is left:

- **The signal cuts the wait.** Between stretches, `acquireSlot` checks its signal and leaves with
  `cancelled`, as when it waits its turn. With a single long deadline, the signal would not have counted
  until the end.
- **It does not clash with the pool's statement timeout** (ADR 0088: 30 s by default, the same as
  `QUERY_QUEUE_WAIT_SECONDS`). With a `lock_timeout` equal to what is left of the wait, the clock would
  decide which expires first, and if the pool's wins, the connection is closed and the error is
  `internal`, not the usual expired wait.
- **When the stretch ends**, the transaction is rolled back entirely (nothing is left halfway) and the
  step returns as `contended`. If `maxWaitMs` has passed, the call throws `rate_limited` with
  `cause: "queue_timeout"`, the same as today's expired wait, and its turn in the queue is deleted. If
  not, it tries again.
- **`lock_timeout` is never 0**: with 0 the database sets no deadline. It goes from 1 ms up.

### Whoever does not wait (`wait: false`)

This is the case of the long query queue (`query-jobs.ts`): if the step does not get the lock within one
stretch, `acquireSlot` returns `null`, the same as "there is no slot". The query goes back to the queue
with its turn and is retried (`NO_SLOT_RETRY_MS`); if more than `jobTimeoutMs` has passed since it was
submitted, it fails with `connection_busy`, as already happened with a full connection. Before, that
call hung inside the transaction, with the query taken (`running`), until another call gave it up as
interrupted. It does not wait more than one stretch.

### What it costs, and what is assumed

- **Turns can expire.** A waiting turn lives `WAITING_TTL_MS` (5 s) if the waiter does not renew it, and
  it only renews on getting the lock. If someone else's lock lasts longer than that, turns expire and,
  once unjammed, the waiters rejoin the queue at the end: the order of arrival from that period is lost.
  Nobody fails because of it, and nobody exceeds the cap. It is what already happened when a waiter
  paused for long.
- **Without a deadline, waiters on the lock queued in the database's order**; now, after each stretch, a
  retrier goes back to the end of that line. With millisecond steps and other people's slow locks it is
  not noticeable, and the total wait is still bounded by `maxWaitMs`.
- **`read committed` is assumed**, Postgres's default isolation level (ADR 0061 explains why the
  migration lock asks for it explicitly). Under `repeatable read` the step would see the slots as they
  were before waiting for the lock and the cap would not hold. The app's database does not change it and
  no test asks for it; if someone did, the cap test goes red.

### Closing and releasing, in a single transaction

`finish` (closes the query in any way) closes the row and releases the slot in one transaction, and
`failAbandoned` (gives up as interrupted those that lost their lease) closes and releases or shortens
the slot, also in one (it reads the rows again inside, with `for update`, to release the slot they have
recorded at close time). `query_job.slot_id` is not a foreign key to `query_slot`, so closing and
releasing do not wait for each other because of a key. If the process dies in between, the database
rolls back both: the query stays open with its slot recorded, and the cleanup of interrupted queries
picks it up. What is not done inside the transaction is the history (`recordClosed`) or deleting a lost
result's file: they are not what ties up the slot. `cancelQueryJob` released no slot: a queued query
(`queued`) never has a slot recorded, because one is only recorded when taken, and a query only goes
back to `queued` without a slot.

### For the tasks that follow

- **Taking the slot and noting it in the query are still two writes** (`acquireSlot`, and
  then the `update` of `query_job.slot_id`). If the process dies between the two, the slot is left without
  an owner until it expires. It does not pass the cap and it is not "on closing", so it was not closed here; fixing it
  asks for the allocation to receive the caller's transaction, or for the slot to be born with its owner.
  It goes as an issue.
- **A long transaction that changes a connection** (`update` or `delete` of its row) no longer hangs
  the queue, but it does leave it returning `queue_timeout` while it lasts. If any does so for
  minutes (today `connections.ts` and `files.ts` are short; `packages/platform` and the catalog were not
  reviewed), that transaction had better not touch the connection's row.
- **Task 24 (load)** can measure how many `contended` there are per minute under load: they are not
  counted today.

### How it is tested

- `query-slots.test.ts` (7 new, "the connection's lock does not wait without a deadline"): another
  client's transaction that inserts a row pointing at the connection and does not commit; another that
  has locked the row (`for update`) and another that changes it (`update`), each with `wait: true` (it
  returns as an expired wait, after more than one deadline stretch, and does not leave its turn behind)
  and with `wait: false` (it returns `null`, with a queue wait of one minute); canceling while the lock
  is taken; and whoever waits their turn keeps it and gets the slot when it is released. They wait for
  facts (`pg_stat_activity`: that a statement is waiting for a lock), not for times; if the code hangs,
  the test's deadline closes them, and the other transaction closes itself along with it. With `main`'s
  code, six of the seven fail on the deadline (the turn one passes: it is a regression test).
- `query-jobs.test.ts` (3 new): a database trigger makes the slot's `delete` fail (on finishing, and on
  giving up as interrupted a query with no set time) or its `update` (on shortening it, with the time
  set), as if the process died between the two writes. No process is killed: the trigger proves they are
  all or nothing, which is what the database guarantees when the connection is cut. With `main`, the
  query is left closed with its slot ownerless (all three fail); now it stays open with its slot, and
  the next call closes it and releases it.

## Note of 27-Dec-2026: canceling asks for the same permission as looking

`cancelQueryJob` only checked that the query was the requester's own: someone who had lost `query.edit`
could no longer view it, but could cancel it. It exposed no data and touched nobody else's things. It
was decided that it require the permission, like the other routes, instead of noting an exception:
viewing and canceling share `assertStillQueries` and answer 404, as if the query did not exist.

The cost: someone who loses the permission while their query runs can no longer stop it; it goes on
until it finishes or reaches its maximum time (`QUERY_JOB_TIMEOUT_SECONDS`). One still waiting fails
with `forbidden` when it is authorized again, without touching the source.
