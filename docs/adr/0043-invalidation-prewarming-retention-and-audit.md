# 0043. Manual invalidation, prewarming, history retention and F1 audit

Date: 2026-11-19. Status: accepted, reviewed. Task 19 of F1. What is marked as a proposal was not asked for.

What was asked: invalidating the cache by hand, prewarming, a configurable retention of the
run history (90 days by default) and the list of F1 audit actions. It is finished
when each action appears in the audit log and the cleanup runs through the queue.

## Decision

### Invalidating by hand

`invalidateQueryCache` (ADR 0041) already changed the generation of a scope. Now it has its
routes, its permission, its audit and its screen (`cache-invalidation.ts`):

| Scope           | Route                                                  | Permission            |
| --------------- | ------------------------------------------------------ | --------------------- |
| A dataset       | `POST /api/w/[slug]/datasets/[id]/cache/invalidate`    | `query.edit`          |
| A connection    | `POST /api/w/[slug]/connections/[id]/cache/invalidate` | `connection.manage`   |
| The whole space | `POST /api/w/[slug]/cache/invalidate`                  | `workspace.configure` |

- Permissions that already exist are used: no new one, so the contract of ADR 0006 does not change.
  Each scope asks for the same as choosing its cache policy asks; the whole space asks for
  `workspace.configure` (proposal).
- The dataset or the connection have to be of the space: if not, `not_found` and without an audit
  row.
- **The row and the change go together.** Inside a transaction: permission, checking the target,
  `recordAudit` and, at the end, changing the generation. If the cache fails, the transaction is undone
  and no row is left saying what did not happen. (If the database fails right after changing the
  generation, it remains invalidated without a row: it is the safe side.)
- Audit action: `cache.invalidated`, with `entityType` `dataset`, `connection` or
  `workspace` (for the whole space) and `after: { scope }`.
- Screen: a button in the dataset's Cache tab, another in the connection detail and another
  at the foot of the list of connections (the whole space, only for whoever has
  `workspace.configure`). The texts go through the `cacheInvalidate.*` keys.

### Prewarming

A dataset can be marked so the queue recalculates its **published version with the default
values** as soon as what is saved expires (`prewarm.ts`).

- **There is no system actor** (ADR 0006), so it runs as a person: whoever turned it on,
  who is saved in `dataset.prewarm_user_id` (migration 0025). `runQuery` reads them again on
  each run. If they are no longer a member or can no longer edit queries, the dataset is skipped, it is noted
  in the log (`query.prewarm.skipped`) and it is looked at again in an hour. The screen warns
  ("is not being prewarmed") and proposes turning it on again.
- **The scope is that person's.** The key carries the access decision (ADR 0032): with an
  access policy, prewarming leaves ready what belongs to whoever turned it on, and whoever has another
  scope still goes to the source. Without a policy, everyone shares. There is a test of both things.
- **It runs the same as the direct path:** same limits of the installation and the connection, without
  `background`, so the key is the one a reader will ask for (with other limits it would warm a
  key nobody asks for).
- **What it looks at and when.** A queue task, every minute (`query.prewarm`). It takes up to 10
  datasets per round (`for update skip locked`: two instances at once do not take the same one) and
  moves their next turn in the same transaction. With `cache: "fill"`, `runQuery` computes only if
  there is nothing valid under the key; if there is, or if the policy in force saves nothing, it throws
  `QueryPrewarmSkipped` and **notes no run**: a minute without news does not fill the
  history. What it does compute is left with `origin: "prewarm"` and goes through the schema change
  warning (ADR 0038), which is what was asked: detecting it before a reader sees it.
- **Failures.** A query that fails remains as a failed run and the dataset waits 15 minutes
  (a broken dataset does not leave 1,440 rows a day). Without a policy that saves: 10 minutes.
- **Only the published version**, with the default values of its parameters. A parameter without
  a default value fails on each attempt (every 15 minutes) and is left in view in the history.
- Turning it on or off leaves `dataset.prewarm_changed` (before and after, with who). Asking for it is
  `query.edit`. Each time someone turns it on they become the owner of the run.
- Route: `PUT /api/w/[slug]/datasets/[id]/cache/prewarm` with `{ "enabled": true }`; the cache's
  record (`GET .../cache`) brings `prewarm: { enabled, byUserId, active }`.

### History retention

- Variable `QUERY_RUN_RETENTION_DAYS` (90 by default, from 1 to 3650). The hourly cleanup
  (`housekeeping`) deletes from `query_run` what passed the retention by `created_at`, in batches of
  5,000 and up to 20 rounds per run: what is left is taken by the next hour.
- **It runs through the queue**: it is the installation's `housekeeping` task, with its run in
  `job_run`. The retention arrives through `handleTick` → `tick` → `housekeeping`.
- It leaves `query_run.pruned` for each space and each batch something was deleted from (`{ runs,
  olderThan, retentionDays }`, without author: the task did it). With the history up to date it is one row
  per hour and per space; with a large backlog, up to 20 in that hour. A cleanup that deletes
  nothing leaves no row.
- This bounds what ADRs 0031 and 0036 had flagged: the source's message can repeat a
  value, and the history saves it; now it does not save it longer than the retention.

### Old uploads through the queue

The cleanup of uploads that were not finished or not loaded (ADR 0040) goes from "on uploading another
file to the same connection" to a queue task every hour (`file_upload.sweep`), in all
spaces, up to 200 per round. It deletes the parts and the row, and leaves `file_upload.expired` for each
one (without author). The cleanup on uploading stays, with the same function, and also leaves its row. It does not
remove the uploads of a connection that has a load in progress (review, proposal: see "Changes
from the review").

### The app's tasks in the installation's queue

`tick` knew only the installation's tasks. Now it accepts `appJobs` (a definition and its
schedule) and creates and runs them through the same `job` and `job_run` table: exclusive take, maximum
time, failures and abandonment, without a separate mechanism. The app assembles them in `appJobsOf` (`tick.ts`),
with what the long query queue already brings.

### The list of F1 audit actions

The closed list (`AUDIT_ACTIONS`) adds, with its text in Spanish and English:

| Action                         | When                                                                  |
| ------------------------------ | --------------------------------------------------------------------- |
| `cache.invalidated`            | Someone invalidates the cache of a dataset, a connection or the space |
| `connection.tested`            | A saved connection is tested (`{ ok }`, without the diagnosis)        |
| `connection.catalog_refreshed` | A connection's catalog is read (`{ resources, truncated }`)           |
| `dataset.prewarm_changed`      | Prewarming is turned on or off                                        |
| `query_run.pruned`             | The cleanup deletes expired history                                   |
| `file_upload.expired`          | The cleanup removes an expired upload                                 |

Together with those of tasks 3, 5, 12, 13, 14, 16 and 17 (`connection.*`, `dataset.*`,
`data_access.*`, `materialization.*`, `dataset.schema_changed`, `file_upload.*`), they are all of
F1's. The rows never carry secrets, parameter values or result rows. A test
checks that each action of the list has its text in both languages.

What is **not** audited, and why (proposal): reading the saved catalog and running a query
(the `query_run` history is already their trail), and **canceling a long query**, which ADR 0034
left to this task: canceling what one asked for oneself does not change the configuration, and it remains in the
log (`query.job.cancel_requested`).

## For the tasks that follow

- **F2 (pages):** a page that reads a dataset with prewarming on receives from the cache what
  the queue left, if its access scope is that of whoever turned it on. If prewarming is wanted
  to serve all scopes, it has to be decided with which scope to warm (today, that of
  one person).
- **F4 (scheduled refreshes):** prewarming is "recalculate on expiry"; fine scheduling
  (at this time, with these values) is F4's. It can replace `prewarm_next_at` with its own
  calendar without changing `runQuery` (`cache: "fill"`).
- **Periodic reading of the catalog through the queue** (ADR 0037): it was not done. `appJobs` is the place.
- **Task 24 (load):** measure the cost of the prewarming task with many datasets (today, 10 per
  minute, one after another) and of the cleanup with an installation that generates more than 100,000
  runs a day (the cap is 100,000 per hour).
- **Another new audit action:** it goes to `AUDIT_ACTIONS` with its text in both languages.
- **Changing the shape of a `dataset` column** that counts for prewarming requires its migration;
  there is no new saved document, so there is no schema version to raise (ADR 0005).

## Proposals (they were not asked for)

- Invalidation permissions (`workspace.configure` for the whole space).
- Prewarming with the scope of whoever turns it on, without a system actor.
- Waits of 1, 10 and 15 minutes, 10 datasets per round, 5,000 rows per cleanup batch.
- `connection.tested`, which the internal log asked for ("test") and did not exist.
- Not auditing the cancellation of a long query.
- `QUERY_RUN_RETENTION_DAYS` per installation, not per space.

## What it does not cover (remains open)

- **"Serve and refresh"** (delivering what expired while it is refreshed): it is not there; ADR 0041 left
  it to this task or to F4. Prewarming covers the case of whoever turns it on; not that of a
  reader who arrives just at expiry.
- **A listing of the history** (`query_run`) and who sees the `error` field, which can repeat a
  value of the source (ADR 0031 and 0036): there is no screen or route, so there was nothing to decide. Whoever
  writes them has to decide it; retention only bounds how long it lasts.
- **The part's race** (ADR 0040): a part that arrives just when the cleanup discards its
  upload can be left without an owner in the file store. It was not closed: it asks for taking the upload's
  row on saving each part.
- **The prior analysis of a load** (review): while the file is read to find out the
  types there is no `loading` row yet, so an upload that just turns 24 hours old can
  lose its parts in that window. Closing it asks for `loadUpload` to leave a mark before opening
  the file.
- **The periodic reading of the catalog** (ADR 0037).
- **Prewarming does not distinguish "default values" from "the most used ones"**: it warms only the
  key of the default values.
- A very large history cleanup (more than 100,000 expired rows) takes several hours to
  catch up.

## How it is tested

- `cache-operations.test.ts` (21; there were 18 on delivery), with the real database, the Postgres cache and a source that
  counts queries: invalidating each scope goes back to the source only in its scope; each
  invalidation leaves its row with its author; whoever cannot (reader, editor on a connection or
  on everything, target of another space) neither invalidates nor leaves a row; if the cache fails, no
  row is left. Prewarming: it computes what expired and another person of the same scope receives it from the cache
  without another query (with the control without prewarming); it leaves no rows while what is saved is valid; on
  expiring it computes again; it recovers after invalidating; two instances at once, one query;
  it does not look at what is unpublished or what does not save; whoever turned it on is no longer a member; a failure
  waits 15 minutes; with an access policy, another scope does not receive what was warmed. Since the
  review: whoever lost the permission waits an hour, without a policy that saves it waits ten minutes
  and a canceled signal computes nothing.
- `retention-and-audit.test.ts` (14; there were 11), through `handleTick`, which is where the queue runs: 91 days
  goes and 89 stays; with 30 days the 40-day one goes; per space and in more than one batch (5,200 rows);
  `housekeeping`, `query.prewarm` and `file_upload.sweep` leave their run in `job_run`; the expired upload
  and its parts go, the recent one and the already loaded one stay; testing and reading the catalog
  leave their row without data of the source (not even with a test that fails); each action has its text
  in both languages; and, since the review, the upload cleanup does not touch that of a connection with
  a load in progress (it does that of a load stuck past its deadline, and that of another connection).
- `connection-boundary.test.ts`: `prewarm.ts` enters the list of those who call the engine.
- `jobs.test.ts`, `dataset-client.test.ts` and `datasets-ui.test.tsx`: the new count of the
  cleanup, the client's routes and the button in both languages.
- `e2e/cache.spec.ts` (+1): from the screen and the API of the built app, invalidating a dataset,
  a connection and everything; another's dataset gives 404; turning prewarming on and, with a call from the
  scheduler, the next reader receives what was warmed from the cache; the audit log shows the four
  invalidations and the prewarming change.

## Changes from the review

Cold, blind review of this build and of another of the same task that does not go into
`main` (the pilot of task 19). Nothing serious: the finishing condition is met (each new action
appears in the audit log and the cleanup runs through the queue, by `handleTick`). What follows
are minor ones; what is marked as a proposal was not asked for.

Checked without leaving anything in the repo: each new audit row was removed one by one (all six),
the step of retention and of the app's tasks through `handleTick`, and 14 defenses of prewarming
and invalidation. All made some test fail except four (below), which now have it.

1. **The upload cleanup does not remove those of a connection with a load in progress** (proposal). The
   upload being loaded does not carry `table_name` until the end, so from outside it is the same as an
   abandoned one: one that just turned 24 hours old lost its parts and its row halfway through the
   load. Now `sweepStaleUploads` skips those of a connection with a `loading` row started
   less than `MATERIALIZATION_MAX_LOAD_MS` ago; a row stuck beyond that deadline stops
   no one. It covers the load into the database, not the prior analysis (above, "What it does not cover"). A test
   written before, which failed without the fix; another two fix that a stuck load and that of another
   connection do not protect.
2. **Four prewarming defenses without test** (proposal of tests, without code change):
   the one-hour wait of whoever lost the permission, the ten-minute one without a policy that saves,
   the canceled signal and the check of `query.edit` before running. Removing any of
   the four made nothing fail; now each one has its test and fails without its defense.
3. **A text key without use** (`cache.prewarm.enabledBy`), removed from es and en.
4. **The ADR said less**: there were 18 tests in `cache-operations.test.ts`, not 17, and the history
   cleanup leaves one row per space **and per batch**, not one per space.

Noted, without change:

- **`query_run.pruned` is one row per hour and per space, forever.** The audit log has no
  retention and that row is maintenance, not anyone's change: over time it pushes down
  the rows that are. It can be filtered by action. If it gets in the way, one per
  day can be left. The team decides.
- **Each connection test leaves a row**, and testing can be done very often (the test has its
  attempt limit, not the audit's).
- **A parameter without a default value** fails on each prewarming attempt (every 15 minutes).
  It is left in view in the history, but the screen does not warn of it.
- With a test environment tight on connections (100 in the test Postgres), one of the
  four full runs of `pnpm test` done in the review failed in
  `query-cache-files.test.ts` for "remaining connection slots": it does not touch this task and passed in the
  other three.
