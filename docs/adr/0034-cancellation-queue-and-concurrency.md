# 0034. Cancellation, long queries through the queue and concurrency per connection

Date: 2026-11-18. Status: the builder's proposal, reviewed on the same day by another session with
the plan's reviewer model; what the review changed is in "Changes from the review", at the
end. Task 11 of F1. What is marked as a proposal was not asked for.

What was asked: canceling a query all the way to the source, that a long query run through F0's queue
and be asked about by its number (the same in server mode and in serverless), and a maximum of simultaneous
queries per connection with a short queue, so that a page with twenty widgets does not exhaust the
source. It is finished when a query of several minutes finishes in serverless mode and can be
canceled. From task 9 (ADR 0031): the per-connection limit adjustment goes into
`narrowLimits`.

## Decision

### Concurrency per connection

- **One slot per running query.** Table `query_slot` (migration 0021): one row per query
  that occupies the connection (`running`) or waits its turn (`waiting`). It is taken and released in
  short transactions, under the lock of the connection's row. There are no session locks, no
  shared memory, no transactions open while the source works: it serves with several
  instances and with the connection intermediary in transaction mode (ADR 0017). Each row expires
  on its own, so a process that went down does not leave the connection occupied: the running one, at the query's
  time plus a margin; the waiting one, at 5 s if whoever waits stops renewing it (it changed in
  the review).
- **Short queue, in order of arrival.** The one that does not fit waits its turn, looking every 25 to 250 ms,
  up to `QUERY_QUEUE_WAIT_SECONDS` (30); with `QUERY_QUEUE_MAX` (16) waiting, the next one does not
  get in. In both cases the response is 429 `rate_limited` with `reason: "connection_busy"` and
  `cause: "queue_full" | "queue_timeout"`. A new query does not get ahead of those that
  wait. Whoever cancels while waiting leaves with `cancelled` and gives up their turn.
- **The cap.** `QUERY_MAX_CONCURRENT` (4) is the installation's ceiling; each connection can
  lower it (`connection.query_max_concurrent`), never raise it. The time waiting in the queue does not
  count in the query's time: this starts on having a slot.
- **Where it goes in the engine.** It is step 7, right before opening the session. What comes out of the
  cache (task 10) does not go through here.

### Per-connection limits

- Five columns with an integer value from 1, empty by default, in `connection`: rows, seconds,
  result megabytes, gigabytes read and queries at a time. Columns and not a document, so
  it does not fall under the documents' schema version (ADR 0005).
- They go in through `narrowLimits(techo, conexión, petición)`: the lower of each. A connection with
  more than the installation stays at the ceiling.
- The connection's time holds for the queries that wait for the response; the background
  ones have their own (below).
- They are changed through `PATCH /api/w/[slug]/connections/[id]` with `queryLimits` (`null` removes one) and
  through a new section of the connection's screen. They remain in the connection's audit.

### Long queries through the queue

- **Three routes.** `POST /api/w/[slug]/queries/jobs` (same body as `queries/run`; answers 202
  with the number), `GET .../queries/jobs/[jobId]` (state and, if it finished well, the result) and
  `POST .../queries/jobs/[jobId]/cancel`. `queries/run` stays the same: it waits for the response inside
  the request and its maximum time is `QUERY_TIMEOUT_SECONDS`.
- **It is checked on asking.** Permission (`query.edit`), parameters and read-only filter run on
  asking, with the same steps 1 to 4 of the execution (`prepareRun`): a request that is not valid
  answers its error at that moment. What is saved is what is already resolved (the version of the dataset
  that was checked, not the one published when its turn comes in the queue).
- **A single execution, a single number.** The job's number is also that of its row in
  `query_run` (`runId`). The execution is `runQuery`, the same path as always: the history is
  written once, with the duration of all the calls.
- **Table `query_job`.** State shared between instances: `queued`, `running`, `succeeded`,
  `failed`, `cancelled`; who took it and until when (`lease_until`); `run_after`; the slot it
  occupies; the source's receipt; the cancel mark; when it is cut by time
  (`deadline_at`); where the result was left and when it expires.
- **The queue is the task entry point.** Each call to `/api/internal/tick` (ADR 0012)
  runs, together with the installation's tasks and without either waiting for the other, what
  `runQueryJobs` takes: what is pending, with `FOR UPDATE SKIP LOCKED` and a lease with expiry. Two
  instances do not take the same one. The `job` table is not used: there each task has one run
  open at a time and a fixed cap of five minutes, and a long query is one row per request.
- **In server mode, without waiting for the call.** The process stays alive after answering:
  `kickQueryJobs` takes what was asked immediately (at most eight at a time per process). In serverless
  what runs after answering gets cut, so it is not done: it starts on the scheduler's next call
  (ADR 0017).
- **Two paths, depending on what the source knows how to do:**
  1. **With `async_jobs`** (ADR 0022). One call launches the query (`start`) and saves the
     receipt; each following call asks (`check`) and the one that sees it finished collects the
     result (`collect`) with the same walk of limits and normalization as `executeQuery`,
     which is reused as is by giving it an `execute` that calls `collect`. No call lasts
     more than a few seconds: it finishes in serverless with any maximum time per function. If the
     process stays alive, it waits in the same process. Canceling is `stop`.
  2. **Without `async_jobs`** (Postgres, for example). The call that takes it runs it whole. **The
     query cannot last longer than that call**: in serverless, the platform's maximum time per function
     rules (ADR 0017). A cut function leaves the query failed as
     interrupted (`abandoned`) and it is not launched again on its own: it would be running twice something that
     the source may still be running. Each call takes a single whole query
     (`WHOLE_RUNS_PER_TICK`).
- **The chain of times of a long query.** Ceiling `QUERY_JOB_TIMEOUT_SECONDS` (900), which
  a request can lower with `limits.timeoutMs`; the time runs from when it has a slot in the
  connection, not from when it was asked for. The slot expires at that time plus 30 s and a margin; the lease
  lasts a minute and whoever runs the query renews it while alive (it changed in the review). The
  scheduler (`deploy/scheduler.mjs`) waits 330 s per call by default: for longer
  queries `TICK_TIMEOUT_SECONDS` has to be raised.
- **If the connection has no slot**, the query goes back to the queue with its turn (retry in 3 s)
  instead of waiting inside the call; if it goes over its maximum time waiting, it fails with
  `rate_limited`.

### Cancellation

- **Of a request that waits** (`queries/run`): closing the tab or cutting the request activates
  the signal, which reaches the source where the connector declares `cancel` (it was already there, ADR 0031 and
  0026). The editor adds a Cancel button that cuts the request. It remains as `cancelled` in the
  history. There is a walk that checks it against real Postgres: the query stops
  appearing in `pg_stat_activity`.
- **Of a long query:** the cancel route closes on the spot what did not start; on what is
  running, it leaves a mark (`cancel_requested_at`) and brings `run_after` forward. Whoever runs it looks at the
  mark every second (`CANCEL_POLL_MS`) and activates the signal: it cuts it in the source (with `cancel`)
  or calls `stop` (with `async_jobs`, on the following call). It works even if it comes from another
  instance, because the only thing shared is the row.
- **What remains.** `cancelled` in `query_job` and in `query_run`, the slot released, the
  receipt deleted.

### What is saved, and who sees it

- **The requested query is sealed** with the secrets' box (context `query-job/<espacio>/
  <número>`) because it carries the parameters' values, which ADR 0031 does not allow to be saved in the clear.
  It is deleted (empty column, with a database rule that requires it) as soon as the query finishes,
  in any way. It carries its version (`request_version`); an instance that does not know it does not
  take it.
- **The result** is left in the file store (`query-jobs/<espacio>/<número>.json`, with its
  version) and not in the database, and expires after `QUERY_JOB_RESULT_HOURS` (24); each task call
  deletes what has expired, and every ten minutes the orphan files (a deleted connection takes its
  rows with it). While it has not expired it can be asked for as many times as needed.
- **Only whoever asked for it** sees the state and the result and can cancel, and while they can still
  run queries (`query.edit`): results depend on each person's context variables.
  For anyone else, 404.
- **It is authorized again on running**: if whoever asked is no longer a member or can no longer run, the
  query fails with `forbidden` without touching the source (and, since it did not pass authorization, without a row
  in the history).
- **The history (ADR 0031, step 9).** Every requested query that passed authorization leaves its row
  in `query_run`, with the job's number: the one that runs (`runQuery`) and also the one that is closed
  without running well, for having been left interrupted (`abandoned`) or for waiting too long for a slot
  (`rate_limited`); these two are left without the dataset or the fingerprint, which the saved query no longer
  has. The only ones that leave no row are those canceled before starting to run: they never
  got to be run.
- **Closing happens only once.** The close only holds if the query is still running: a call that
  had already gone past its lease and that another gave up as interrupted does not rewrite it as successful (and deletes the
  result it managed to save).
- An error of the source remains in the row as whoever edits receives it (with the original message) and
  only whoever asked for it sees it.

## Proposals (they were not asked for)

- The two tables (`query_job`, `query_slot`) and the five columns of `connection`.
- `QUERY_MAX_CONCURRENT` (4), `QUERY_QUEUE_MAX` (16), `QUERY_QUEUE_WAIT_SECONDS` (30),
  `QUERY_JOB_TIMEOUT_SECONDS` (900) and `QUERY_JOB_RESULT_HOURS` (24), and 429 for the full queue.
- The `queries/jobs` routes and that `queries/run` not move to the background on its own: whoever asks
  chooses. The editor offers "Run in the background" and its time-out message suggests it.
- That the result go to the file store and that only whoever asked for it see it.
- An interrupted query is not launched again (instead of retrying).
- The editor's Cancel and "Run in the background" buttons, and the limits section of the
  connection's screen.
- In CI, the walks job adds the test S3 service, and a third walks installation
  runs in serverless mode (only if there is `TEST_S3_*`).

## What it costs

- **A long query against a source without `async_jobs` in serverless occupies a whole
  task call.** The scheduler of `deploy/scheduler.mjs` leaves four calls in flight: with
  four of these, a fifth query and the heartbeat wait. There is no fix without the source
  knowing how to launch jobs or without a separate execution route, with its own time.
- A new task call (in serverless, every one) lists the results store once
  to look for orphan files; they are few and they expire in 24 hours.
- Waiting for a turn looks at the database every 25 to 250 ms for each query that waits. With the short
  queue it is little; the load test (task 24) measures it.
- With the task queue, a query asked for in serverless waits up to the scheduler's
  period before starting (20 s with that of `deploy/`, a minute with the platform's).
- The cancellation of a long query takes up to a second to reach whoever runs it, and on
  a source with `async_jobs` in serverless, until the following call.
- There is no limit of long queries per person: task 24 does it.

## What it touches in the engine, to merge with tasks 10 and 25

Each point is bounded so the clash is small:

- `packages/query/src/execute.ts`: only `limitError` is exported. Nothing else changes.
- `apps/web/src/server/query-run.ts`:
  - steps 1 to 4 move out of `runQuery` to `authorize` and `prepareRun` (plus `checkRunRequest`, which
    whoever asks for a long query uses). **Task 25 (data access) must put its part inside
    `prepareRun`**, so it holds the same for what runs directly and for what runs through the queue.
    The queue's authorization goes through `authorize` again on running.
  - step 7 (opening the session and running) is wrapped by the connection's slot and by
    `request.driver`, which replaces `executeQuery` when the caller asks for it (this is how a
    source with `async_jobs` runs). **Task 10 (cache) goes after `prepareRun` and before
    taking the slot**: what comes out of the cache does not occupy a connection. The shared wait for an
    identical key (step 5) also goes before, so whoever waits does not hold a slot.
  - `QueryRunDeps` adds `concurrency`; `QueryRunRequest` adds `runId`, `slot`, `background`,
    `priorMs` and `driver`; `QueryRunTarget` adds `stored`.
- `apps/web/src/server/tick.ts`: the call also runs `runQueryJobs`.
- `packages/db`: migration **0014**. The journal (`_journal.json`) requires that `idx` be the position
  and that the dates grow: on merging with migrations 0012 and 0013 of the other tasks they have to
  be left in that order and mine generated again if needed (`pnpm db:drift` warns of it).
  It is also added to `F1_TABLES` and to the foreign key test of `schema.test.ts`.

## For the tasks that follow

- **10 (cache):** what was said above. For a long query the cache is looked at inside `runQuery`
  as always, on running; it remains, if wanted, to look at it also on asking for it in order to answer
  immediately. `from_cache` in the history and `origin: "cache"` in the result already exist.
- **19 (retention, audit):** the rows of `query_job` and their files are deleted by each task
  call on expiring; `query_run` stays under its 90-day retention. Canceling a long
  query remains in the log (`query.job.cancel_requested`), not in the audit: the
  task decides.
- **24 (load, limit per person):** measure twenty requests to a connection with a cap of 4 (queue,
  429, waiting times), the cost of looking at the slots in the database, and how many long queries
  fit in the scheduler before starving the heartbeat. A cap of long queries
  per person and per space is missing.
- **25 (data access):** `prepareRun`, above. The saved query is the already resolved one but without
  row filters: the worker builds it again with whoever asked for it.
- **20 (connector guide):** a source that wants long queries in serverless without tying up a
  call declares `async_jobs`; the guide says so. The conformance suite already tests its four
  methods.
- **F2 (pages):** `origin: "page"` is already in `query_job`. A page does not ask for long queries
  today; if it does, the state route uses whoever asked, not whoever looks.

## How it is tested

- `apps/web/src/server/query-slots.test.ts` (9), with the real database and two connections to it
  as two instances: the cap, the order of arrival, the full queue, the waiting time, canceling
  while waiting, an expired slot and 24 requests at a time without passing the cap.
- `apps/web/src/server/query-jobs.test.ts` (22): each task call builds its dependencies from
  scratch, like a serverless function; what passes from one to another is the database and the source. A
  source with `async_jobs` that finishes after four calls; canceling halfway (with `stop` in
  the source); maximum time; the one that runs whole; canceling from another instance; a call that
  is cut; the full connection; two instances at a time; who sees what; the permission that is lost; the
  unknown version; what has expired; an error of the source. The saved query does not contain the
  text or the values.
- `query-run.test.ts` (+6): the connection's limits and their caps, the time, concurrency
  with cap 1, the full queue in the history, canceling while waiting and the slot of a query that
  fails.
- `connections.test.ts` (+1), `dataset-client.test.ts` (+5) and the language keys test.
- Walks (against real Postgres, with the real connector): `consultas-largas.spec.ts`
  (cutting the request cuts the query in the source; asking for, querying and canceling a long one; cap 1
  serves one at a time), `consultas-largas-editor.spec.ts` (the editor's two buttons) and
  `consultas-largas-serverless.spec.ts` (the app with `RUN_MODE=serverless` and the files in S3:
  the query waits for the task call, finishes inside it and is canceled from another
  request). The measurement of several minutes is in the F1 log.

## Changes from the review (2026-11-18)

Another session reviewed the task from scratch, against the condition of done, ADRs 0012, 0016,
0017, 0022, 0026 and 0031 and the whole diff. The tests and the repository's checks passed, and
the serverless walk too. What follows was found looking for races, leases that expire,
queries that keep going in the source and calls cut halfway. Each point was checked with a
test that failed before the fix and passes after. There are two exceptions, which are said in their
place: suspending over a closed query and canceling while estimating.

**The condition of done, now demonstrated.** Before, nothing proved that the queued query
lasted longer than a request allows: the serverless walk ran a query of 6 s with
the default request time (30 s). Now:

- `query-jobs.test.ts`: with a request's time at 300 ms, the same query through
  `queries/run` fails by time and through the queue finishes well.
- `consultas-largas-serverless.spec.ts`: the walks' serverless installation runs with
  `QUERY_TIMEOUT_SECONDS=3`. The 6 s query through `queries/run` fails by time (and stops
  running in the source); through the queue it finishes inside the task call.
- The code was broken on purpose to see the tests fail. With long queries using a
  request's time, the unit test fails. With the queue running after answering in
  serverless and without looking at the cancel mark, the two serverless walks fail.

**Serious ones, fixed:**

- **A cut call left the query "running" for up to fifteen minutes.** The lease was worth
  `QUERY_JOB_TIMEOUT_SECONDS` plus 30 s, even if the query asked for two minutes. Meanwhile,
  nobody read the cancel mark, the state said `running` and the slot in the connection stayed
  taken for the same time. Now:
  - the lease lasts a minute (`HEARTBEAT_LEASE_MS`), and whoever runs the query renews it on the
    same pass in which it looks at the cancel mark;
  - a cut call is left `abandoned` in at most a minute;
  - the slot lasts what the query can last in the source (its time, not the ceiling), plus the
    margin.

  On giving it up as interrupted, the slot is **not** released. It stays until the end of the query's
  time plus the margin, because the source may still be running it: Postgres only cuts it through
  `statement_timeout`. Releasing it earlier would let more queries through than the cap.
- **Whoever went down waiting for a slot jammed the connection's queue.** Their waiting row expired
  after `QUERY_QUEUE_WAIT_SECONDS` plus 10 s (40 s). Since nobody gets ahead, those arriving behind
  waited or received 429 with the connection free. Besides, whoever found their row deleted
  received `queue_full`. Now the turn expires after 5 s if it is not renewed (`WAITING_TTL_MS`; whoever
  waits renews it on each pass), and whoever lost their row goes back to the queue.
- **A database error after taking the slot left it taken.** If something failed between taking
  the slot and passing the query to the engine (setting the time, looking up whoever asked), the exception
  came out of `work`. The slot stayed occupied until expiring and the query, in `running` until
  the lease expired. Now all that goes inside the same `try`: the query is closed as
  `internal` with `reason: "start_failed"`, leaves its row in the history and the slot is released.
- **Two calls that collected the same job left the query without a result.** With a source
  with `async_jobs`, if the lease expired while one call was collecting, another could collect it too.
  Both wrote the same file, only one closed, and the other deleted the file on losing the
  close: it was left `succeeded` and the result answered 404. Now the one that loses only deletes its
  file if it is not the one that stayed in the row. No connector of today declares `async_jobs`; the
  test uses the fake source.

**Minor ones, fixed:**

- A query canceled before taking a slot (with the signal already cut) was left as an `internal`
  failure instead of `cancelled`. In `main` it came out as canceled; it is that way again. The same on
  canceling while a source with `async_jobs` estimates. This last case has no test of its own:
  the fake source does not allow canceling halfway through the estimate. It is the same one-line
  change as that of the signal already cut, which does have one.
- The result of a long query could be read for 24 h even if whoever asked for it had
  lost `query.edit`. Now the state and the result ask for the permission again: without it, 404.
- The queue looked at the first `2 × tope` pending queries in order. With twenty or more
  whole queries waiting (one is taken per call), those of sources with `async_jobs` were never
  taken. Now they are looked for separately: the whole ones up to their cap, and the others in what
  is left.
- A query another call had already closed, or whose row was deleted with its connection, kept
  running in the source until finishing. Now the pass that looks at the cancel mark also
  cuts if the row is no longer in `running`.
- Going back to the queue (without a slot), suspending (source with `async_jobs`) and saving the source's
  receipt now require that the query still be in `running`. Before, a query that another call
  had given up as interrupted went back to `queued` and was run again. And if the source launched the
  job for a query already closed, that job was left running with nobody to stop it.
  Now it is not reopened, and the job is stopped in the source. Both things have a test. Suspending
  over a closed query had no visible effect: it only touched the lease, not the state. Its guard
  is only defensive, and has no test.
- The editor kept asking about a long query, every few seconds, after leaving
  it. Now, on leaving, it stops asking (`signal` in `runInBackground`) and the long query
  stays in the queue. A query that waits for a response (`queries/run`) is cut on leaving, and with
  it the query in the source, as if Cancel had been pressed.

**Noted, without change:**

- **A connection's time does not bound long queries.** `connection.query_timeout_seconds`
  only holds for those that wait for a response. Whoever lowers a connection's time to take care of the
  source cannot bound the long ones: their cap is the installation's. Proposal of the review:
  a sixth column (`query_job_timeout_seconds`), or that today's hold for both. It touches
  migration 0014.
- **Long queries do not go into the connection's short queue.** Without a slot, they try
  again after 3 s, and those that wait for a response do line up: with constant direct traffic,
  a long one can wait up to its maximum time and fail with `rate_limited`. Task 24 measures it.
- **A whole query occupies a task call** (it was already in "What it costs"). The
  scheduler leaves four in flight, and `TICK_TIMEOUT_SECONDS` (330) is less than
  `QUERY_JOB_TIMEOUT_SECONDS` (900). Task 24.
- **A job launched in the source can be left orphaned.** It happens if a query with a receipt
  fails outside its source path: for example, if whoever asked for it loses the permission between
  two calls. It is closed without calling `stop`, and the source runs it up to its own time. No
  connector of today declares `async_jobs`.
- **Schema versions outside the registry.** The saved query (`request_version`) and the
  result's file (`schemaVersion`) carry their version, but do not go through the document
  registry of ADR 0005. It is the same case as the connections' `settingsVersion`. It remains as an
  exception; changing either of the two requires its conversion with a test all the same.
- **`query_slot` has no `workspace_id`.** It hangs from the connection, which does have it, and is deleted
  with it. It is an exception to the rule that every row of a space carry it.
- **`apps/web/.env.example`** still lacks the five new variables. The builder could not
  write it and the review did not try; they still have to be added.
- **What the renewed lease costs.** If the app's database stops answering for more than a minute,
  whoever runs a long query cannot renew its lease. The next call that looks gives it up as
  interrupted, and whoever was running it cuts it in the source on seeing it is no longer in `running`. Before,
  the query would have survived that outage. It was accepted in exchange for noticing a dead call
  within a minute.
- Each `GET` of a query's state looks, in the whole table, for the interrupted ones. They are few
  rows, but it is one query for each question of the editor; task 24 measures it.
- The order of arrival between instances comes from each row's number (uuidv7, with each
  instance's clock): with clocks out of step it is approximate.

**Expected clashes with task 25 (data access)**, for whoever joins the branches:

- Task 25 changes the body of `runQuery`, which here was split into `authorize` and `prepareRun`.
  The access decision and the fingerprint (`queryFingerprint`) have to go inside `prepareRun`,
  so they also hold for the queue.
- `StoredTarget` does not say whether the saved query is the published version or the draft (only
  `version === null` for the draft). Task 25 decides by
  `target.kind === "dataset" && source === "published"`: a saved query would pass for free
  text. Adding the datum forces raising `QUERY_JOB_REQUEST_VERSION` with its conversion.
- `DriverInput` does not carry the access, so `asyncDriver`'s own `executeQuery` would not
  filter.
- `storedResultSchema`, `runResultSchema` and `jobViewSchema` (in `query-api.ts`) are strict and
  reject a `masked` field: adding it forces raising the result's version.
- A saved result survives a change of the policy for 24 h, and the state does not
  decide the access again, only the permission.
- The changes to `answerError` and `canSeeSource` change the error that is left saved in the
  query.
- Migrations 0012 (task 25) and 0014 (this one) clash in the journal's `idx` and in
  `MIGRATION_COUNT`.
- Both touch `queries/run/route.ts`, `dataset-client.ts`, `dataset-api.ts` and the message
  files.

**New tests from the review:**

- `query-slots.test.ts`, +2: whoever went down while waiting does not jam the queue; whoever lost their row
  goes back to it.
- `query-jobs.test.ts`, +10:
  - the condition of done;
  - the renewed lease and the slot bounded to the query's time;
  - the slot of an interrupted one that stays until its time;
  - the database error after taking the slot;
  - the queries of sources with `async_jobs` behind twenty-five whole ones;
  - the double collection;
  - the permission lost before reading the result;
  - the row deleted while it runs;
  - going back to the queue without reopening a closed query;
  - the job launched in the source for a closed query, which is stopped.

  Besides, the test of "a live call that went past its lease" now checks that the query is
  cut in the source.
- `query-run.test.ts`, +1: the signal already cut is left as `cancelled`.
- `dataset-client.test.ts`, +1: stopping looking at a long query stops asking.
- `consultas-largas-serverless.spec.ts`: the direct query fails by time and the same one through the
  queue finishes.

## Integration with the access contract (2026-11-18)

On joining this branch with `main`, which brings the data access contract (task 25, ADR 0032), the
queue had to apply the contract the same as the direct path. Before the fix, through the queue:
what was saved ran as free SQL, the hidden column arrived, whoever has limited scope could
ask for free SQL, a saved result was delivered even if the rule had changed, the source
that launches jobs received a row cap that cut before filtering, and the source's
message was left saved with a policy in between.

The new tests are in `query-jobs-access.test.ts` (39). The first 37 were written
before the fix, and 33 failed without it; many for one same cause, what was saved running as
free SQL. The other four already passed: whoever loses full access between asking and running
(two, because the merge already decided on running), the control without policy, and the query saved in
form 1, which the database already read as free SQL. The last two (losing the permission to see what is
sensitive, through each path) were added afterwards. To see which test watches each defense,
twelve were removed one by one, and each made at least one test fail; the last two fail without
the fingerprint comparison.

**What changed, and why:**

- **The decision goes in `prepareRun`** (`decideRunAccess`), with the fingerprint (`queryFingerprint`) that
  carries it. With a dataset's published version its policy decides; if not, it is free SQL and
  asks to see the whole connection. Since asking (`checkRunRequest`) and running (`runQuery`) go through there,
  the queue decides twice: on asking it rejects whoever cannot, and leaves the attempt's row in the
  history, like the direct path; on running it decides again with whoever asked as they are today.
- **The saved query says whether it is the published one.** `StoredTarget.dataset` adds `source` and
  `published` (the version and its columns). `QUERY_JOB_REQUEST_VERSION` becomes 2, and form 1 is
  read as draft, that is, free SQL: the most closed. With `published` saved, the warning that
  the source changed (`noteResultSchema`) also runs through the queue; before it did not run.
- **A dataset deleted between asking and running does not run without its policy.** The policy goes with the
  dataset and the decision would come out empty. After deciding it is checked that the dataset is still there; if not,
  `not_found`. It holds for the direct path too.
- **The engine is the only one that runs.** `QueryDriver` no longer returns rows: it returns the session from
  which one collects (`DrivenSession`). `asyncDriver` launches, asks and builds that session, and
  `runQuery` makes a single call to `executeQuery`, with the decision. On launching it asks the
  source for the same cap the engine would ask for (`sourceRowLimit`, of `@mixto/query`): without a cap if
  there is a row filter. So `execute.ts` no longer exports only `limitError`: it also exports
  `sourceRowLimit`. The single door test (`connection-boundary.test.ts`) adds the
  queue to those that call `runQuery` and names its exception: `start` and `collect` through `.call`.
- **The saved result carries the decision it was built with.** `QUERY_JOB_RESULT_VERSION` becomes 2:
  the columns accept `masked` and the result carries `access`. It is the dataset with an HMAC of the
  decision (`accessKey`), or the connection if it was free SQL. On reading it, `getQueryJob` asks
  `sameAccessToday`. If the rule changed (the values of whoever asked, their permission to see what is
  sensitive, the policy, a dataset that receives it) or, in free SQL, they no longer see the whole connection,
  it answers 409 `conflict` with
  `reason: "access_changed"` and does not deliver what was saved (ADR 0032, "For the tasks that follow",
  task 11; see "Review of the integration"). The editor shows it
  with its text, in es and en. Form 1 is read as free SQL over its connection: without policies in
  it, it is delivered to whoever asked, as before; with policies, only if they see the whole connection.
- **The source's message.** With a policy in between, the queue does not save it in the row of
  the long query (`canSeeSource` is false with `background && governed`). The history and the
  log already left it out (`record`). Without a policy it is saved whole, as before.
- **Migration.** This branch's 0014 ended up as `0021_query_jobs` (idx 16, after 0020),
  regenerated with drizzle-kit and with the same SQL. `MIGRATION_COUNT` becomes 17.
- **Tests of task 11 touched by the new version:** in `query-jobs.test.ts`, the version of
  the saved query is read from `QUERY_JOB_REQUEST_VERSION` (before, a fixed 1), and the unknown
  version is that one plus one (before, 2, which is now the known one). In task 25's tests,
  the dependencies add `concurrency`, which the type requires.
- **Two changes of the queue's behavior, without a rule asking for them:** a dataset deleted between
  asking and running now fails with `not_found` (before what was saved ran), and the warning that the
  source changed now also runs through the queue.

**What could not be met through the queue** (noted, without change):

- **Whoever sees the whole connection does not receive the source's message through the queue** when there is a
  policy: what the queue delivers is what was saved, and the message is not saved. They have to
  run again through the direct path to read it.
- **A source that launches jobs builds the whole result on its side.** The row filter is
  applied by the engine on collecting. With a filter, on launching there is no row cap (only the time and the
  bytes read), and the unfiltered result stays in the source until it is stopped or expires. Through
  the direct path the engine stops reading on gathering the visible ones; here the source already computed it.
- **If the rule changes between launching and collecting**, the query collects with the decision of the call
  that collects, but the source already received the cap of the earlier decision. Going from seeing everything to a
  filter can leave the result short without marking it cut. It never delivers more: the filter and
  the columns are today's.
- **The state of a query that did not finish well** (queued, running, failed) is
  authorized again with the permission, not with the access decision. It carries no rows, and its error does not carry the
  source's message when there is a policy.
- **More cases of orphan jobs in the source** (it changed in the integration review: now it
  is stopped). If between launching and collecting whoever asked loses
  the access, or the dataset is deleted, the query is closed with `forbidden` or `not_found` without calling
  `stop`, and the source keeps running it up to its own time. It is not collected, so nothing is
  leaked, but the warehouse charges per read. It widens the case the review already noted ("A job
  launched in the source can be left orphaned"), which said that no connector declared
  `async_jobs`: the warehouse already declares it.

**Task 15's warehouse**, which arrived in `main` during this integration, is the first real
source with `async_jobs`: the queue drives it with `asyncDriver`. Its `start` does not pass the row
cap to the source (only the bytes and the time), and `collect` reads with the engine's limits: the
short result through a change of rule between launching and collecting does not happen to it. The queue's
tests use the test source (`memory-sql`); there is no test of the queue against the simulated
warehouse.

## Review of the integration (2026-11-18)

Another session, with the plan's reviewer model, reviewed cold the crossing of the queue with the access
contract (ADR 0032): the code of the latest commits, not just this document. It looked for a
query through the queue delivering to someone a row or a column they must not see, or leaving a
datum that is not theirs in the long query's row, the history, the logs or the saved result.

**No path was found by which a row or the value of a column reaches whoever must
not see it.** There is a single call to `executeQuery`, and the decision it reads with is that of the call that
collects. What changed, each thing with its test seen to fail before the fix:

**Serious ones:** none.

**Minor ones, fixed:**

- **What was saved of a deleted dataset was delivered again.** The decision of a dataset that no
  longer exists comes out empty, the same as that of one that never had a policy. A result built when
  the dataset had no policy stopped being delivered on giving it one (409), and was delivered again
  on deleting the dataset, because deleting takes the policy with it. Now `sameAccessToday` requires that the
  dataset still be there, as `decideRunAccess` already required on running. It costs that the result of a
  deleted dataset stops being readable even if it never had a policy.
- **The job left without an owner in the source is now stopped.** If between launching and collecting
  whoever asked loses the permission or the access, or the dataset is deleted, the query was closed without
  calling `stop` and the source kept running it up to its own time. The same if it was
  canceled while the collecting call was opening the session (this case was read in the code and has
  no test of its own; the other three do). Task 15's warehouse charges per read. Now `work` asks for `stopSourceJob` (in `query-run.ts`, which is what opens sessions)
  when the query is closed without having reached whoever drives its source. It reads and delivers
  nothing, so it carries no access decision. It replaces what "A job launched in the
  source can be left orphaned" and "More cases of orphan jobs in the source" said.
- **The single door test let the queue run on its own.** The exception
  added for the queue accepted `execute` and `read` through `.call`, not only `start` and `collect`, and
  nothing checked that the queue not read the cursor it collects. It was checked by changing the code: with
  the queue calling `execute.call(session, …)`, or reading `collect`'s cursor itself and
  noting the rows in the log, `connection-boundary.test.ts` passed; in the second case
  the 47 tests passed. Now:
  - the exception holds only for `start` and `collect`, also through `.apply` and `.bind`;
  - nobody in the app takes `execute` or `read` out of a session, and a cursor (`.next(`) is read only by
    those of a new list, `CURSOR_READERS`, today empty. Task 17 (file upload, still
    not merged) reads cursors in `server/files.ts`: on joining it is going to fail on purpose, and it is
    added to that list with its test, as it already does with those that open sessions;
  - in the queue, `collect` appears three times and no more, and its call is the `execute` of the
    session the engine receives.
- **A hidden column left the warning that the source had changed.** The warning
  (`noteResultSchema`) compares the columns the published version saved with those of the
  result, and a hidden one reaches nobody who reads the dataset. Each execution of a dataset with
  a hidden column marked that the source had removed it. It already happened in `main` through the direct
  path, and the integration took it to the queue too. Now hidden ones are not compared, and a
  real change in another column still gets marked. It is not a leak: the warning carries
  column names, not values.
- **"ADR 0032, rule 7" does not exist.** The code and this document cited that rule for not
  delivering what was saved when the rule changes. ADR 0032 has six rules and three of the cache.
  What it does say, in "For the tasks that follow", task 11: "Its result belongs to that access
  key: whoever collects it goes through the same decision". The citations now point there. ADR 0032
  was not touched.

**Tests that were missing**, without change to the code (they passed on being written):

- **What changes between launching the job and collecting it.** The 39 tests changed the rule before
  the first task call or after saving the result, never in between. Now,
  with the job already launched in the source: other values, no value, losing the permission to see
  what is sensitive, a policy that arrives and one that stops matching. In each case what is collected is what
  the direct path would give today, what is saved in the store does not carry the earlier one, and the source
  ran a single job.
- **The source's message when it fails on asking or on collecting.** The existing test only
  made the source fail on launching. Now also on `check` and on `collect`, with the dataset with a
  policy and with free SQL over the connection of the source that launches jobs.
- **A query that comes out well leaves no values** in the long query's row, the history
  or the log.

**Defenses removed one by one** (23 changes to the code, none stays in the repo), each with at
least one failing test: free SQL without requiring seeing the whole connection; not checking that the dataset
is still there, on running and on delivering; what was saved without the dataset's decision; the usual
row cap on launching with a filter; not asking whether the rule changed, and each branch of that question
separately (free SQL, fingerprint, only if what was saved had a policy, only if there is one today); form 1
of the query read as published; form 1 of the result read as a dataset without policy;
the rejected attempt without its row in the history; the source's message in the row of the
long query, in the history and in the log; the engine without the decision when the queue
drives; the `masked` mark; deciding on delivery with the request's actor without reading it again; not
stopping the job without an owner; and the three changes to the queue of the single door test. Two
more changes (the error that comes out with the original inside, and the internal failure noted whole in the
log) no test of the queue sees: the queue does not note the error's cause, and its
tests do not provoke an internal failure. Task 25's tests watch them
(`data-access.test.ts`), which fail with each one.

**`sourceRowLimit`: acceptable, not serious.** Without a row cap when there is a filter is what ADR
0032 already asks through the direct path. For the warehouse it does not change what is charged: its `start` and its
`execute` launch the same job and neither passes the row cap to the source, which always
builds the whole result. What is charged is bounded by the prior dry run and the byte cap that
travels to the source, the same through both paths. Nor does it take down the app: the engine reads in batches
(the warehouse delivers pages of at most 10,000 rows), discards what does not pass the door and keeps
only the visible rows, up to the row and size cap; the query's time bounds it.
A future source that does heed the row cap on launching builds more with a filter: its
connector trims it on its own, as ADR 0032 already says.

**Noted, without change:**

- **Collecting with a row filter may not fit in one call.** With a filter, the call that
  collects reads the whole result from the source. In serverless, if the function is cut there, the
  query is not left interrupted (it has a receipt): another call collects it again from the
  start, until its time expires and it fails by time. It does not deliver more, but "no
  call lasts more than a few seconds" does not hold for that case. Read in the code, without a test.
  For task 24.
- **Publishing another version does not invalidate what was saved.** The fingerprint that goes with the result carries the
  dataset and the decision, not the version. If someone publishes a new version to remove a
  column, whoever already asked for the previous one can read its result for up to 24 hours. It is not a change of
  rule (ADR 0032 protects against whoever reads, not against whoever writes), but its cache rule 1 does
  ask for the version in the key. Proposal: add the published version to the fingerprint. The team decides it.
- **The result that is no longer delivered stays in the store** until it expires. Nobody reads it through the
  app, and if the rule goes back to what it was it is delivered again.
- **Canceling does not ask for the permission again.** Whoever lost `query.edit` can still cancel their
  own and see its state and its error, without result. It was left so on purpose: canceling stops an
  expense.
- **The saved error of a query without a policy** carries the source's message, and it is still
  shown to whoever asked for it even if a policy arrives later. It is what they already received on running.
- **Jobs are left without an owner** if the source does not answer on asking (the query is closed with
  that error and is not stopped), if the session cannot be opened to stop, or if the source rejects
  the cut: it remains in the log (`query.job.stop_failed`), with the error's class.
- **A call to the source that does not answer is not cut by the query's time.** Whoever drives
  a source that launches jobs looks at the time between one call and another (`check`, `start`), not
  during. The automatic review of another change pointed it out. The slot in the connection expires on its own, so
  it does not jam it forever, and the warehouse puts its own deadline on each request. It does not touch
  access; it remains for task 20 (connector guide) or 24.
- **There is no test of the queue against the simulated warehouse**, as the integration already said.

**Checked**, without cache: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`,
`pnpm check:agnostic` and `node scripts/check-migrations.mjs`. Migration `0021_query_jobs` was
applied twice on an empty database (17 migrations, the two tables and the five columns), and
on a database with the 16 of `main`, which applies it and stays the same on repeating. The 32 walks,
with the turn, none skipped. The numbers of the tests are in the F1 log.

## The allocation lock (fix, 2026-11-22)

Status: in main, not reviewed. The review of its own found it (minor ones 1 and 2 of its report).
Level N3, without migration. It touches `query-slots.ts` and `query-jobs.ts`; it does not touch `query-run*.ts`, nor the
signature of `acquireSlot`, nor the error the engine sees.

### What was happening

1. **The allocation stalled on any open transaction that pointed to the connection.** Each
   step took the connection's row with `for update`, and that waits for the `for key share` that, through
   the foreign key, any insert into a table that points to the connection takes (`dataset`,
   `materialization`, `file_upload`, `catalog_snapshot`, the secrets, `query_slot`). The wait
   was inside the transaction: neither `maxWaitMs` nor the signal cut it. Measured in another change:
   `acquireSlot` with `maxWaitMs: 200` was still blocked at 1.5 s.
2. **Closing the query and releasing its slot were two writes.** A process that died between the
   two left the query closed and the slot without an owner until it expired.

### Which lock is taken, and why

- **`for no key update` on the connection's row.** Two steps of the allocation still
  exclude each other (this lock conflicts with itself), which is what keeps the cap: each step counts
  the running slots with the lock already taken, and the database, in `read committed`, shows it
  what the previous step committed. But it no longer conflicts with the `for key share` of the inserts that
  point to the connection. The cap test (that of `query-slots.test.ts` and the two cap ones of
  `query-jobs.test.ts`) goes red if this lock is removed: it was checked by removing it.
- **What does still conflict** is what changes or deletes the connection's row (an `update`, a
  `delete`, a `for update` of another transaction). One of those, slow, no longer leaves the
  queue hanging: see the deadline.
- **Why not an advisory lock** (`pg_advisory_xact_lock`). The key would have to come from a
  hash of the connection's number, a datum that can repeat: two connections would wait for each
  other for no reason, and there would be no way to tell it apart from a real conflict. The session one
  (`pg_advisory_lock`) does not serve with the connection intermediary in transaction mode (ADR 0017).
  And it does not guard against the connection being deleted while allocating, which the row does. The row is already the
  resource being allocated; no other key is needed.
- **Why not `for share` or `for key share`**: they do not exclude each other, and the cap would be passed.

### The deadline: stretches of 250 ms

The whole step runs with a `lock_timeout` local to its transaction (`set_config('lock_timeout', …, true)`
as the first statement), so any lock of the step, not only the row's one (the `delete` of
what expired against a taken row of `query_slot`, or the foreign key check on
inserting), has a deadline. The deadline is not all that is left of `maxWaitMs` but a stretch,
`LOCK_WAIT_MS` (250 ms), or less if less is left:

- **The signal cuts the wait.** Between one stretch and another `acquireSlot` looks at its signal and leaves with
  `cancelled`, as when it waits its turn. With a single long deadline, the signal would not have counted
  until the end.
- **It does not clash with the pool's statement deadline** (ADR 0088: 30 s by default, the same as
  `QUERY_QUEUE_WAIT_SECONDS`). With a `lock_timeout` equal to what is left of the wait, which one expires
  first would be decided by the clock, and if the pool's wins the connection is closed and the error is
  `internal`, not the usual expired wait.
- **Once the stretch is over**, the transaction is undone whole (nothing is left halfway) and the step returns
  as `contended`. If `maxWaitMs` has already passed, the call throws `rate_limited` with
  `cause: "queue_timeout"`, the same as an expired wait of today, and its turn in the queue is deleted.
  If not, it tries again.
- **The `lock_timeout` is never 0**: with 0 the database puts no deadline. It goes from 1 ms upwards.

### Whoever does not wait (`wait: false`)

It is the case of the long query queue (`query-jobs.ts`): if the step does not get the lock in
one stretch, `acquireSlot` returns `null`, the same as "there is no slot". The query goes back to the queue
with its turn and is retried (`NO_SLOT_RETRY_MS`); if more than `jobTimeoutMs` passes since it was asked for,
it fails with `connection_busy`, as already happened with a full connection. Before, that call hung
inside the transaction, with the query taken (`running`), until another call gave it up as
interrupted. It does not wait more than one stretch.

### What it costs, and what is assumed

- **Turns can expire.** A waiting turn lives `WAITING_TTL_MS` (5 s) if whoever waits does not
  renew it, and it renews only on getting the lock. If someone else's lock lasts longer than that, the
  turns expire and, once unjammed, those that were waiting go back to the queue at the end: the order
  of arrival of that stretch of time is lost. Nobody fails for that, and nobody passes the cap. It is what already happened with a
  long pause of whoever was waiting.
- **Without a deadline the lock waited in the database's order**; now, after each stretch, whoever retries
  goes back to the end of that line. With steps of milliseconds and someone else's slow locks it is not noticed, and the
  total wait is still bounded by `maxWaitMs`.
- **`read committed` is assumed**, Postgres's default isolation (ADR 0061 explains why
  the migrations' lock asks for it on purpose). With `repeatable read` the step would see the
  slots from before waiting for the lock and the cap would not hold. The app's database does not change it
  and no test asks for it; if someone changed it, the cap test goes red.

### Closing and releasing, in a single transaction

`finish` (closes the query in any way) closes the row and releases the slot in one
transaction, and `failAbandoned` (gives up as interrupted those that lost their lease) closes and releases or
shortens the slot, also in one (it reads the rows again inside, with `for update`, to release the
slot they have noted on closing). `query_job.slot_id` is not a foreign key of `query_slot`, so
closing and releasing do not wait for each other because of a key. If the process dies in between, the database undoes both: the query
stays open with its slot noted, and the cleanup of the interrupted ones picks it up. What is not done
inside the transaction is the history (`recordClosed`) or deleting the file of a lost
result: they are not what ties up the slot. `cancelQueryJob` released no slot: a query in the
queue (`queued`) never has a slot noted, because a slot is noted only on taking it and one goes back to
`queued` only without a slot.

### For the tasks that follow

- **Taking the slot and noting it in the query are still two writes** (`acquireSlot`, and
  then the `update` of `query_job.slot_id`). If the process dies between the two, the slot is left without
  an owner until it expires. It does not pass the cap and it is not "on closing", so it was not closed here; fixing it
  asks for the allocation to receive the caller's transaction, or for the slot to be born with its owner.
  It goes as an issue.
- **A long transaction that changes a connection** (`update` or `delete` of its row) no longer hangs
  the queue, but it does leave it returning `queue_timeout` while it lasts. If any does so for
  minutes (today `connections.ts` and `files.ts` are short; `packages/platform` and the catalog were not
  reviewed), it is advisable that that transaction not touch the connection's row.
- **Task 24 (load)** can measure how many `contended` per minute there are under load: they are not counted
  today.

### How it is tested

- `query-slots.test.ts` (7 new, "the connection's lock does not wait without a deadline"): a transaction
  of another client that inserts a row that points to the connection and does not commit; another that has
  taken the row (`for update`) and another that changes it (`update`), each with `wait: true` (it returns
  as an expired wait, with more than one stretch of deadline, and does not leave its turn) and with `wait: false`
  (it returns `null`, with a queue wait of one minute); canceling while the lock is
  taken; and whoever waits their turn keeps it and receives the slot on releasing. They wait for facts
  (`pg_stat_activity`: that a statement is waiting for a lock), not for times; if the code hangs, the test's
  deadline closes them, and the other transaction closes itself with it. With the code of `main`, six of the seven
  fail by deadline (that of the turn passes: it is a regression one).
- `query-jobs.test.ts` (3 new): a trigger in the database makes the `delete` of the slot fail (on
  finishing, and on giving up as interrupted a query without a set time) or its `update` (on shortening it,
  with the time set), as if the process died between the two writes. No process is killed:
  the trigger proves they are all or nothing, which is what the database guarantees when the connection is cut. With `main`, the query is left closed with its
  slot without an owner (the three fail); now it stays open and with its slot, and the following call
  closes it and releases it.

## Note of 27-Dec-2026: canceling asks for the same permission as looking

`cancelQueryJob` only checked that the query was one's own: whoever had lost `query.edit` could no
longer look at it, but could cancel it. It opened no data and touched nobody else's things. It was chosen that it ask for the
permission, like the other routes, instead of noting an exception: looking and canceling share
`assertStillQueries` and answer 404, as if the query did not exist.

What it costs: the query of whoever loses the permission while it runs can no longer be cut by that
person; it goes on until it finishes or until its maximum time (`QUERY_JOB_TIMEOUT_SECONDS`). The one still
waiting fails with `forbidden` on being authorized again, without touching the source.
