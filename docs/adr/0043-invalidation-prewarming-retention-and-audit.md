# 0043. Manual invalidation, prewarming, history retention and F1 audit

Phase and task: F1 · 19

Date: 2026-11-19. Status: accepted, reviewed. Task 19 of F1. Anything marked as a proposal was not
requested.

The request: manual cache invalidation, prewarming, a configurable retention for the run history (90
days by default) and the list of F1 audit actions. It is done when each action appears in the audit log
and the cleanup runs through the queue.

## Decision

### Invalidating by hand

`invalidateQueryCache` (ADR 0041) already changed a scope's generation. Now it has its routes,
permission, audit and screen (`cache-invalidation.ts`):

| Scope           | Route                                                  | Permission            |
| --------------- | ------------------------------------------------------ | --------------------- |
| A dataset       | `POST /api/w/[slug]/datasets/[id]/cache/invalidate`    | `query.edit`          |
| A connection    | `POST /api/w/[slug]/connections/[id]/cache/invalidate` | `connection.manage`   |
| The whole space | `POST /api/w/[slug]/cache/invalidate`                  | `workspace.configure` |

- Existing permissions are used: no new one, so the contract of ADR 0006 does not change. Each scope
  requires the same as choosing its cache policy; the whole space requires `workspace.configure`
  (proposal).
- The dataset or connection has to belong to the space: if not, `not_found`, with no audit row.
- **The row and the change go together.** Inside a transaction: permission, checking the target,
  `recordAudit` and, last, changing the generation. If the cache fails, the transaction is rolled back
  and no row is left saying something that did not happen. (If the database fails right after changing
  the generation, it is left invalidated without a row: that is the safe side.)
- Audit action: `cache.invalidated`, with `entityType` `dataset`, `connection` or `workspace` (for the
  whole space) and `after: { scope }`.
- Screen: a button in the dataset's Cache tab, another in the connection detail and another at the foot
  of the connections list (the whole space, only for those with `workspace.configure`). The texts go
  through the `cacheInvalidate.*` keys.

### Prewarming

A dataset can be marked so that the queue recomputes its **published version with the default values**
as soon as what was saved expires (`prewarm.ts`).

- **There is no system actor** (ADR 0006), so it runs as a person: whoever turned it on, stored in
  `dataset.prewarm_user_id` (migration 0025). `runQuery` reads them again on each run. If they are no
  longer a member or can no longer edit queries, the dataset is skipped, it is logged
  (`query.prewarm.skipped`) and checked again in an hour. The screen warns ("is not being prewarmed")
  and suggests turning it on again.
- **The scope is that person's.** The key carries the access decision (ADR 0032): with an access policy,
  prewarming prepares the result for whoever turned it on, and someone with a different scope still goes
  to the source. Without a policy, everyone shares. There is a test for both.
- **It runs like the direct path:** the same installation and connection limits, without `background`,
  so the key is the one a reader will ask for (with other limits it would warm a key nobody asks for).
- **What it checks and when.** A queue task, every minute (`query.prewarm`). It takes up to 10 datasets
  per round (`for update skip locked`: two instances at once do not take the same one) and moves their
  next turn in the same transaction. With `cache: "fill"`, `runQuery` computes only if nothing valid is
  under the key; if there is, or if the policy in force saves nothing, it throws `QueryPrewarmSkipped`
  and **records no run**: a minute with nothing new does not fill the history. What it does compute is
  recorded with `origin: "prewarm"` and goes through the schema change warning (ADR 0038), which is what
  was asked: detecting it before a reader sees it.
- **Failures.** A query that fails is recorded as a failed run and the dataset waits 15 minutes (a
  broken dataset does not leave 1,440 rows a day). With no policy that saves: 10 minutes.
- **Only the published version**, with its parameters' default values. A parameter without a default
  value fails on every attempt (every 15 minutes) and stays visible in the history.
- Turning it on or off leaves `dataset.prewarm_changed` (before and after, with who). Requesting it
  requires `query.edit`. Each time someone turns it on they become the owner of the execution.
- Route: `PUT /api/w/[slug]/datasets/[id]/cache/prewarm` with `{ "enabled": true }`; the cache record
  (`GET .../cache`) includes `prewarm: { enabled, byUserId, active }`.

### History retention

- Variable `QUERY_RUN_RETENTION_DAYS` (90 by default, 1 to 3650). The hourly cleanup (`housekeeping`)
  deletes from `query_run` what is past retention by `created_at`, in batches of 5,000 and up to 20
  rounds per execution: what remains is taken by the next hour.
- **It runs through the queue**: it is the installation's `housekeeping` task, with its execution in
  `job_run`. The retention arrives via `handleTick` → `tick` → `housekeeping`.
- It leaves `query_run.pruned` for each space and each batch from which something was deleted
  (`{ runs, olderThan, retentionDays }`, without an author: the task did it). With the history up to
  date that is one row per hour per space; with a large backlog, up to 20 in that hour. A cleanup that
  deletes nothing leaves no row.
- This bounds what ADRs 0031 and 0036 had flagged: the source's message may repeat a value, and the
  history keeps it; now it is not kept longer than the retention.

### Old uploads through the queue

The cleanup of uploads that were not finished or not loaded (ADR 0040) moves from "when another file is
uploaded to the same connection" to an hourly queue task (`file_upload.sweep`), across all spaces, up to
200 per round. It deletes the parts and the row, and leaves `file_upload.expired` for each (without an
author). The cleanup on upload remains, with the same function, and also leaves its row. It does not
remove uploads of a connection with a load in progress (review, proposal: see "Changes from the
review").

### The app's tasks in the installation's queue

`tick` only knew the installation's tasks. Now it accepts `appJobs` (a definition and its schedule) and
creates and executes them through the same `job` and `job_run` tables: exclusive claim, maximum time,
failures and abandonment, without a separate mechanism. The app assembles them in `appJobsOf`
(`tick.ts`), with what the long query queue already provides.

### The list of F1 audit actions

The closed list (`AUDIT_ACTIONS`) gains, with its text in Spanish and English:

| Action                         | When                                                                  |
| ------------------------------ | --------------------------------------------------------------------- |
| `cache.invalidated`            | Someone invalidates the cache of a dataset, a connection or the space |
| `connection.tested`            | A saved connection is tested (`{ ok }`, without the diagnosis)        |
| `connection.catalog_refreshed` | A connection's catalog is read (`{ resources, truncated }`)           |
| `dataset.prewarm_changed`      | Prewarming is turned on or off                                        |
| `query_run.pruned`             | The cleanup deletes expired history                                   |
| `file_upload.expired`          | The cleanup removes an expired upload                                 |

Together with those of tasks 3, 5, 12, 13, 14, 16 and 17 (`connection.*`, `dataset.*`, `data_access.*`,
`materialization.*`, `dataset.schema_changed`, `file_upload.*`), they are all of F1's. Rows never carry
secrets, parameter values or result rows. A test checks that every action on the list has its text in
both languages.

What is **not** audited, and why (proposal): reading the saved catalog and running a query (the
`query_run` history is already their trace), and **cancelling a long query**, which ADR 0034 left to
this task: cancelling what you requested yourself does not change the configuration, and it stays in the
log (`query.job.cancel_requested`).

## For the tasks that follow

- **F2 (pages):** a page reading a dataset with prewarming on gets from the cache what the queue left,
  if its access scope is that of whoever turned it on. If prewarming is meant to serve every scope, the
  scope to warm with has to be decided (today, one person's).
- **F4 (scheduled refreshes):** prewarming is "recompute on expiry"; fine-grained scheduling (at this
  time, with these values) belongs to F4. It can replace `prewarm_next_at` with its own schedule without
  changing `runQuery` (`cache: "fill"`).
- **Periodic catalog reading through the queue** (ADR 0037): not done. `appJobs` is the place.
- **Task 24 (load):** measure the cost of the prewarming task with many datasets (today, 10 per minute,
  one after another) and of the cleanup on an installation generating more than 100,000 runs a day (the
  cap is 100,000 per hour).
- **Another new audit action:** it goes into `AUDIT_ACTIONS` with its text in both languages.
- **Changing the shape of a `dataset` column** that counts for prewarming requires its migration; there
  is no new saved document, so there is no schema version to raise (ADR 0005).

## Proposals (not requested)

- Invalidation permissions (`workspace.configure` for the whole space).
- Prewarming with the scope of whoever turns it on, without a system actor.
- Waits of 1, 10 and 15 minutes, 10 datasets per round, 5,000 rows per cleanup batch.
- `connection.tested`, which the internal log asked for ("test") and did not exist.
- Not auditing the cancellation of a long query.
- `QUERY_RUN_RETENTION_DAYS` per installation, not per space.

## What it does not cover (remains open)

- **"Serve and refresh"** (delivering expired data while it is refreshed): not included; ADR 0041 left
  it to this task or to F4. Prewarming covers the case of whoever turns it on; not a reader who arrives
  right at expiry.
- **A listing of the history** (`query_run`) and who sees the `error` field, which may repeat a value
  from the source (ADR 0031 and 0036): there is no screen or route, so there was nothing to decide.
  Whoever writes them has to decide it; retention only bounds how long it lasts.
- **The part race** (ADR 0040): a part arriving just as the cleanup discards its upload can be left
  ownerless in the file store. It was not closed: it requires locking the upload's row when saving each
  part.
- **The pre-analysis of a load** (review): while the file is read to find out the types there is no
  `loading` row yet, so an upload that is just turning 24 hours old can lose its parts in that window.
  Closing it requires `loadUpload` to leave a mark before opening the file.
- **Periodic catalog reading** (ADR 0037).
- **Prewarming does not distinguish "default values" from "the most used ones"**: it only warms the key
  for the default values.
- A very large history cleanup (more than 100,000 expired rows) takes several hours to catch up.

## How it is tested

- `cache-operations.test.ts` (21; there were 18 at delivery), with the real database, the Postgres cache
  and a source that counts queries: invalidating each scope goes back to the source only within that
  scope; each invalidation leaves its row with its author; whoever lacks permission (a reader, an editor
  on a connection or on everything, a target from another space) neither invalidates nor leaves a row;
  if the cache fails, no row is left. Prewarming: it computes what expired and another person of the
  same scope gets it from the cache without another query (with the control without prewarming); it
  leaves no rows while what was saved is valid; on expiry it computes again; it recovers after
  invalidating; two instances at once, one query; it does not look at unpublished datasets or ones that
  save nothing; whoever turned it on is no longer a member; a failure waits 15 minutes; with an access
  policy, another scope does not receive what was warmed. Since the review: whoever lost the permission
  waits an hour, with no policy that saves it waits ten minutes and a cancelled signal computes nothing.
- `retention-and-audit.test.ts` (14; there were 11), through `handleTick`, which is where the queue
  runs: 91 days is removed and 89 stays; with 30 days the 40-day one is removed; per space and in more
  than one batch (5,200 rows); `housekeeping`, `query.prewarm` and `file_upload.sweep` leave their
  execution in `job_run`; the expired upload and its parts are removed, the recent one and the already
  loaded one remain; testing and reading the catalog leave their row without source data (not even with
  a failing test); each action has its text in both languages; and, since the review, the upload cleanup
  does not touch those of a connection with a load in progress (it does touch those of a load stuck past
  its deadline, and those of another connection).
- `connection-boundary.test.ts`: `prewarm.ts` joins the list of those that call the engine.
- `jobs.test.ts`, `dataset-client.test.ts` and `datasets-ui.test.tsx`: the new cleanup count, the
  client's routes and the button in both languages.
- `e2e/cache.spec.ts` (+1): from the screen and the API of the built app, invalidating a dataset, a
  connection and everything; someone else's dataset gives 404; turning prewarming on and, with a
  scheduler call, the next reader gets what was warmed from the cache; the audit log shows the four
  invalidations and the prewarming change.

## Changes from the review

Cold, blind review of this build and of another build of the same task that does not go into `main`
(task 19's pilot). Nothing serious: the done criterion is met (each new action appears in the audit log
and the cleanup runs through the queue, via `handleTick`). What follows are minor items; anything marked
as a proposal was not requested.

Checked, without leaving anything in the repo: each new audit row was removed one at a time (all six),
the retention step and the app tasks step through `handleTick`, and 14 defenses of prewarming and
invalidation. All made some test fail except four (below), which now have one.

1. **The upload cleanup does not remove those of a connection with a load in progress** (proposal). The
   upload being loaded does not carry `table_name` until the end, so from outside it looks the same as
   an abandoned one: one just turning 24 hours old lost its parts and its row in the middle of the load.
   Now `sweepStaleUploads` skips those of a connection with a `loading` row started less than
   `MATERIALIZATION_MAX_LOAD_MS` ago; a row stuck past that deadline stops nobody. It covers the load
   into the database, not the pre-analysis (above, "What it does not cover"). A test written first,
   which failed without the fix; two more pin down that a stuck load and one of another connection do
   not protect.
2. **Four prewarming defenses without a test** (proposal for tests, no code change): the one-hour wait
   for whoever lost the permission, the ten-minute one with no policy that saves, the cancelled signal
   and the `query.edit` check before running. Removing any of the four made nothing fail; now each has
   its test and fails without its defense.
3. **An unused text key** (`cache.prewarm.enabledBy`), removed from es and en.
4. **The ADR understated**: there were 18 tests in `cache-operations.test.ts`, not 17, and the history
   cleanup leaves one row per space **and per batch**, not one per space.

Noted, without change:

- **`query_run.pruned` is one row per hour per space, forever.** The audit log has no retention and that
  row is maintenance, not anyone's change: over time it pushes down the rows that are. It can be
  filtered by action. If it gets in the way, it can be reduced to one per day. The team decides.
- **Each connection test leaves a row**, and testing can be done very often (the test has its own
  attempt limit, not one for the audit log).
- **A parameter without a default value** fails on every prewarming attempt (every 15 minutes). It stays
  visible in the history, but the screen does not warn about it.
- In a test environment tight on connections (100 in the test Postgres), one of the four full
  `pnpm test` runs done in the review failed in `query-cache-files.test.ts` with "remaining connection
  slots": it does not touch this task and passed in the other three.
