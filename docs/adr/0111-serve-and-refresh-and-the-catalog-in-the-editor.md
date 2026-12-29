# 0111. Serve and refresh the expired, the catalog in the editor and the connection's default policy

Date: 2026-11-22. Status: accepted, reviewed. Task 31 of F1 (N3). It carries a review
of its own: it touches `apps/web/src/server/query-run.ts` and `query-run-cache.ts` (the engine and the data
output, `docs/templates/sensitive-routes.md`). What is marked as a proposal was not asked for.

**Contracts approved by the team.** On 22-Nov-2026 it approved the new promise of the cache, as it was
proposed to it (below, "The promise"). It changes the one [ADR 0041](0041-result-cache.md) left
("it never serves an expired result"), which the team approves. The team approved **only** that promise. The other
decisions of the proposal were taken by the orchestrator, not the team: migration 0033 (with the change that
"at most one pending refresh per key" is looked after by a partial unique index on `query_job`, not a
marker in the cache), the refresh through the long query queue, the rejection in `async_jobs`
sources under serverless and the yardstick of the editor's catalog.

## Team decisions

- **22-Nov-2026, the promise.** The cache does not deliver what is expired, except to a dataset that asked for it with
  "serve and refresh": marked, with a cap of its own of 1 second to 7 days, with the same key, and
  recomputed in the background one at a time per key. Off by default. The installation's lifetime
  cap still rules. An invalidation, a new version or a permission change stop
  delivering what is expired immediately.
- **22-Nov-2026, the warning threshold (it came out of the review).** In a connection with a warning threshold
  ([ADR 0090](0090-run-history-and-estimate.md)), the refresh of what is expired runs **without
  asking for confirmation**, the same as prewarming: it is marked in the history
  (`read_unconfirmed`) and in the audit (`query_run.read_unconfirmed`), in the name of whoever received
  what was expired. On turning the option on in a dataset of a connection with a threshold, the screen warns
  that refreshes do not ask to confirm (es/en). Whoever executes still has to confirm.

The task asked for three things: the editor completes tables and columns with the connection's catalog, the
connection sets on screen its default cache policy, and a dataset with "serve and refresh"
delivers what is expired marked and refreshes it in the background.

## The promise

The cache does not deliver what is expired, **except to a dataset that turned the option on**. Then it delivers it
marked, within a cap, with the same key of [ADR 0041](0041-result-cache.md), and
recomputes it in the background one at a time per key. Each sentence, with its test:

1. **What is delivered and how it is marked.** Without the option, everything as before (the tests
   do not change). With it, if there is an entry of the same key expired but within the cap, `runQuery`
   delivers it at once, without going to the source or waiting for anyone. The API response still says
   `origin: "cache"`, with `ageSeconds` and `expiresAt` (already past), and adds `stale: boolean` and
   `refresh: "started" | "pending" | "unavailable" | null` (proposal). The union of `origin` does not
   change. In the editor, a "Previous result" strip says since when it expired and what happened with the
   refresh. Only the published version. Prewarming (`cache: "fill"`), the long query
   queue, the draft and loose SQL never receive what is expired.
2. **Up to how much.** A number of seconds per dataset, from 1 to 604,800 (7 days) (proposal). Off
   by default; on turning it on the screen proposes 1 hour. Past `expires + N` the request takes the
   normal path and waits. The installation's lifetime cap (`QUERY_CACHE_MAX_AGE_HOURS`) is still
   absolute: nothing is delivered older than that, expired or not. **Why there is a cap and not "no
   cap":** if the refresh always fails (source down, permission lost), "no cap" would serve data
   of any age forever and without anyone noticing; the cap obliges saying how much age is
   tolerated and returns the real error when it passes. With a `manual` policy or without cache, the option
   does nothing.
3. **Never anything of someone else's.** What is expired is looked for with the same key: the fingerprint with the access
   decision, the connection and its state, the dataset and its version, the limits, the generations. There is no
   separate key or "the last entry of the dataset". The access decision and `query.edit` are taken on each
   request, before looking.
4. **Who refreshes, and how many at once.** A query of the long query queue
   ([ADR 0034](0034-cancellation-queue-and-concurrency.md)), in the name of whoever received what was expired, with their
   same values and the **same limits** with which it ran (time goes in the key). It is durable:
   it works on serverless. The access decision is taken again on running.
   - **At most one pending refresh per key, across all instances:** the database looks after it, with a
     partial unique index on `query_job.refresh_key` while the job is queued or running.
     A second one that collides is answered `pending`. There is no separate marker in the cache.
   - **At most one computation of the key at once:** the job takes, on running, the same claim with
     an owner of [ADR 0075](0075-the-cache-claim-has-an-owner.md) that `serve`
     uses (`ResultCache.refresh`). If another computes (another refresh or a reader who could no longer receive what
     was expired), it neither computes nor waits, and ends well: it cannot block the place of the connection it already
     holds. A reader who passed the cap and computes inline waits for that same claim.
   - **At most `QUERY_QUEUE_MAX` pending refreshes per connection** (review): counted and
     inserted under the lock of the connection's row. Past the cap the response is
     `refresh: "unavailable"` and what is expired keeps being delivered. And in the queue, what a
     person asked for is taken before any refresh.
   - **At most one refresh per key per minute** (`REFRESH_COOLDOWN_MS`, proposal): after
     one finishes, however it goes, no other of the same key is launched until the minute passes. It is a
     frequency limit, not a safety one: without it, a source that is down would receive one attempt per
     reader. If it is wrong, it is refreshed a bit sooner or a bit later; nothing is ever lost or
     damaged. Meanwhile the response says `refresh: "unavailable"` and what is expired keeps being
     delivered.
   - What else limits it: the place per connection (`query_slot`, ADR 0034). The refresh gets in as one
     more long query; it does not skip the connection's cap.
5. **If it fails, is slow or dies.** It fails: nothing is saved, it stays as a failed run in the
   history and what is expired keeps being delivered up to its cap. It takes longer than its deadline: it is cut by
   time, the same as failing. It dies halfway: the queue closes the job (it stays failed as
   interrupted), the claim expires on its own in 15 seconds, and the next reader who receives what is expired,
   past the minute, launches another. The old entry stays as it was until `store` saves a
   new one. Everything it saves goes through `store` ([ADR 0109](0109-the-cache-is-dated-at-the-start-in-one-place.md)):
   dated at the start, without saving what has already expired.
6. **Invalidate, version, permission.** A manual invalidation (task 19), a new version, moving the
   dataset, changing the connection or its secrets, the limits, the values, the permission or the access
   policy change the key: what is expired of the previous key is not delivered. Turning off the option, or setting
   "no cache", stops delivering it on the next request (today's option decides). Turning it on
   revives nothing: the entry only lives longer if it was saved with the option on.

## How it is made

- **`@mixto/platform`** (`result-cache.ts`): `ServeRequest.staleMs` (tolerance: delivering what is expired
  is an explicit decision of the caller, as ADR 0109 asks), `ServedResult.origin: "stale"`,
  `keepStaleMs` (how much longer what is saved lives in the adapter), and `refresh()`, which takes the
  claim with an owner and reuses `leader`. The suite `testing/result-cache-stale.ts` runs against the
  cache in memory, in Postgres and in Redis, with the test's clock.
  - **Point 1 of [ADR 0109](0109-the-cache-is-dated-at-the-start-in-one-place.md) does not change**
    (review; the PR had changed it to "what is left to it plus `keepStaleMs`"). The entry lives in
    the adapter what its policy has left, with the option or without it. Whoever saves with
    `keepStaleMs` leaves besides **a copy in another key** (`qstale/…`), which lives `keepStaleMs` longer
    and which only whoever asked for what is expired reads. The why is in "Changes from the review". The suite
    of another change passes as it is. What is born expired is still not saved.
  - Whoever saves for others without receiving what is expired (prewarming) passes `keepStaleMs` without
    `staleMs`: it saves for whoever does deliver it, but it computes (there was an error while building it that
    delivered what was expired to prewarming; the prewarming test ties it).
- **Migration 0033** (`0033_cache_stale_and_refresh`): `dataset.cache_stale_seconds` (integer, from 1 to
  604,800, empty = never) and `query_job.refresh_key` with the partial unique index
  `query_job_refresh_pending_idx` and the lookup index `query_job_refresh_idx`. Plain columns: it does not
  change any saved document. No existing row changes.
- **The queue's sealed request goes up from form 3 to 4** (`QUERY_JOB_REQUEST_VERSION`): it carries
  `refresh: { key, keyLimits }` if it is a refresh. A form 3 is read as "it is not a refresh", and
  form 3 does not admit the field. The test of `query-jobs.test.ts` that fixed the version at 3 changed to 4.
- **The refresh saves under the key of whoever received what was expired.** The content limits (rows,
  bytes of the result and bytes read) of the job have to be the same as those of the key; the
  time does not count, because a time cut is an error, never a half result. If the
  installation changed those limits between asking for it and running it, nothing is saved (`limits_changed`).
- **A source that launches jobs (`async_jobs`) on serverless:** the queue looks at the cache on the call
  that launches the job and never saves (ADR 0041, integration with task 11). There the refresh
  would charge at the source without refreshing anything. The option is rejected on turning it on (`stale_not_available`)
  and `runQuery` does not deliver what is expired, even if the column is set. In server mode it does hold.
- **Who refreshes:** `QueryRunDeps.refresh` (the app builds it with `submitRefreshJob`). Without it, no
  dataset delivers what is expired.

## The catalog in the editor

A read-only route, `GET /api/w/[slug]/connections/[id]/catalog/hints`, reads the **saved** snapshot
of the catalog (it never goes to the source) and returns tables that match what was typed and the
columns of the tables the query already names. Today the catalog asks for `connection.manage`; the
editor needs it with `query.edit`, so **it requires `query.edit` and seeing the whole connection**
(`hasFullConnectionAccess`, the same yardstick as the draft and publishing). A connection with a row
rule or a protected column class gives no table or column names to whoever does not see it
whole, neither in the response nor in the error. There is no new permission (the contract of ADR 0006 does not
change). Autocomplete (tables after `FROM`/`JOIN`, columns by alias or by the named
tables) is a pure function in `lib/sql-autocomplete.ts`.

## The connection's default policy

The route existed (ADR 0041). Now the connection screen shows it: which one rules today and where it
comes from, and the form to set it or remove it. It is the same form as the dataset's, extracted
(`components/cache/policy-fields.tsx`). Without a migration.

## What is assumed, and what happens if it fails

- **It is assumed that the cache is shared between instances** (Postgres or Redis) so that the refresh's
  claim orders them. With `CACHE_DRIVER=memory` there is a single instance, which the
  configuration already requires. If it fails, two instances would compute the same: one query extra.
- **With the connection's refresh queue full, the response is `refresh: "unavailable"`**, as
  the proposal said. The PR had not built it (`submitRefreshJob` did not look at the queue); the
  review built it: see "Changes from the review", point 3. Meanwhile what is expired keeps being
  delivered up to its cap.
- **The queue gathers one job per distinct key:** with different parameter values or limits
  there is a key (and a refresh) for each one, up to the connection's cap of pending refreshes.
- **The app's clock does not go back**, as in ADR 0109. If it did, the date of what is saved
  would be that of now and at most it is computed again. Since the review this also holds with the
  option on: a lagging or backward-going clock no longer passes off what is expired as current.
- **A refresh can wait a long time in the queue** (review). Since what a person asks for is taken
  first, with long queries arriving nonstop a refresh may not be taken for a good while.
  While it waits, readers receive `pending` and the refresh occupies one of the places of its
  connection's cap. Nothing is lost: what is expired keeps being delivered up to its cap and, past it, the
  reader computes by the direct path, without the queue.
- **It is assumed that the lock of the connection's row is released in 250 ms** when a refresh is
  going to be counted. If not (another is sharing out places or changing the connection just then), the refresh is not
  queued, the response is `unavailable`, and the next reader asks for it again. Nothing is lost.
- **A refresh that already launched its job at the source in another call** (`ticket`) does not save in the
  cache (`cache: "off"`, ADR 0041): it can only happen in server mode after restarting the process. What was
  computed is discarded; nothing is lost or damaged.
- **A refresh in flight when it is invalidated** saves under the previous key: nobody sees it. A
  refresh still queued when it is invalidated runs afterwards, reads the new generations and
  saves what is new, which is right.

## How it is tested

- `platform/src/testing/result-cache-stale.ts` (27 cases per adapter since the review, with the test's clock):
  memory, Postgres and Redis. Without `staleMs` what is expired is never delivered; with it, marked, without computing
  or claiming, up to `expires + staleMs` (also when the adapter keeps the entry longer: the
  edge belongs to whoever reads), within the lifetime cap; what is saved lives `keepStaleMs` longer and what is born
  expired is not saved; `refresh` computes once, does not wait, releases its claim, does not save if it fails
  or what expired while computing, and a claim of a dead process expires on its own.
- `apps/web/src/server/query-cache-stale.test.ts` (43 cases since the review, **with the three
  adapters**: Postgres with one database per instance, memory with a shared cache and Redis; 129
  in total): each sentence of
  the promise, with two "processes" (two pools of connections) and the real queue. It includes the
  refresh in flight when it is invalidated (with the source held), the one that takes longer than its deadline, the
  source with jobs in server mode and the route with its strict schema.
- `catalog-hints.test.ts`, `sql-autocomplete-catalog.test.ts`, `catalog-hints-client.test.ts`: the
  editor's catalog, with the database (an editor with a row rule or a column class receives
  not a single name, neither in the response nor in the error) and without it (autocomplete).
- `schema.test.ts` and `migration-0033.test.ts`: the two constraints, the unique index and the migration
  over a database with data.
- Walks: `editor-catalogo-y-cache-conexion.spec.ts`, `servir-y-refrescar.spec.ts` and
  `servir-y-refrescar-serverless.spec.ts`.

**The defenses removed one at a time** (without leaving them in the repo): 20 changes. All 20 make some
test fail. Three survived the first time and were fixed with a new test each: the edge
of what the reader accepts was covered by the entry's deadline in the adapter; the remaining deadline of the
job coincides with the reader's on the first run, so using another key was not noticed; and what
the queue saves was covered by what prewarming had left.

| Defense removed                                                    | Tests that fail |
| ------------------------------------------------------------------ | --------------- |
| Not delivering what is expired                                     | 21              |
| The lifetime cap on what is expired                                | 1               |
| The edge of what the reader accepts (`<=`)                         | 3               |
| That what is saved lives `staleMs` longer                          | 21              |
| Not saving what is born expired                                    | 3               |
| The refresh computes even though another holds the claim           | 6               |
| The refresh accepts what is expired when looking again             | 21              |
| The refresh does not release its claim                             | 30              |
| `serve` does not save for whoever delivers expired (`keepStaleMs`) | 18              |
| Delivering without someone to refresh                              | 3               |
| Delivering from a source with jobs on serverless                   | 3               |
| Prewarming receives what is expired                                | 6               |
| The refresh saves with the job's limits (another key)              | 3               |
| Without the review of changed limits                               | 3               |
| Without the one-minute cooldown                                    | 3               |
| Without the unique index on queueing                               | 1               |
| Not marking what is expired (`stale`)                              | 66              |
| The refresh does not save for whoever delivers expired             | 3               |
| The queue does not save for whoever delivers expired               | 3               |
| Turning on the option in a source without a refresh that saves     | 3               |

Of the catalog: without asking to see the whole connection 2 tests fall; without `query.edit`, 1.

## Proposals (they were not asked for)

`stale` and `refresh` in the response; the cap of 1 second to 7 days; the one-minute cooldown;
`ResultCache.refresh`; `keepStaleMs`; form 4 of the queue's request; the lookup index
`query_job_refresh_idx`; the route `GET .../catalog/hints`; the shared policy form.

## For the tasks that follow

- Whoever adds another path that saves (a scheduled refresh of F4, for example) goes through `store`
  and, if it saves for whoever delivers what is expired, passes `keepStaleMs` of the dataset's policy.
- **F2 (pages):** a page that reads a dataset with the option receives `stale: true` and its
  `refresh`; it has to show it (the editor's strip is the reference).
- **Delivering what is expired to a prewarm** is forbidden by a test: do not change it without deciding it.
- Task 21 (measurement): measure the cost of refreshes with many expired datasets at once.

## Changes from the review

A review of its own on 22-Nov-2026 (Fable 5.2, high effort), on another change. Four serious
findings, all four fixed with a test that fails without the fix. Codex did not review this PR
(its review failed for lack of quota): there were no threads to look at.

**Main's tests on the PR's code.** Main's version of each test file the PR changed was put on the
PR's code. Four fail, all four declared in the PR and on
purpose: `query-jobs-access.test.ts` "la consulta guardada lleva la versión de su forma" and
`query-jobs.test.ts` "la forma 3 de la consulta guardada lleva lo aceptado; la 2 se lee sin
confirmación" (they expected form 3; it is 4), and `schema.test.ts` "se pueden correr de nuevo sin
efecto" and "varias instancias pueden migrar a la vez sobre una base vacía" (they expected 27
migrations; there are 28). Those of `datasets-ui`, `dataset-client` and the two of the result cache
pass entirely with main's version.

### 1. The clock: what was expired came out as current and unmarked (serious, of the phase)

With the option, the entry lived in the adapter its policy **plus** the cap of what is expired. The edge
between current and expired was then only in the comparison each process makes with its own
clock. Before this task that edge was also looked after by the entry's deadline in the adapter, which the
cache service counts the same for all instances (ADR 0075 and 0097).

Reproduction: an adapter with its clock, whoever saves with that clock and whoever reads with the clock two
minutes behind. It is saved with `keepStaleMs`, the policy passes, and whoever reads **without** `staleMs`
receives `origin: "cache"` with what is expired. The same saved without `keepStaleMs` (main's) is a
cache miss. In the app: a lagging instance delivered what was expired as current to a dataset
that had just turned the option off, to the long query queue and to prewarming's "it is already
current"; with the option on it delivered it without a mark. It breaks sentences 1 and 2 of the promise.
The suite of what is expired did not see it because it builds the adapter and the cache with a single clock.

Fix (`result-cache.ts`), without touching the `Cache` contract or migrating anything:

- The usual entry again lives what its policy has left, with the option or without it.
  Whoever did not ask for what is expired reads only that key, so they find nothing past its policy,
  whatever time their process has. For whoever does not use the option everything is as in main.
- Whoever saves with `keepStaleMs` leaves besides a copy in another key (`qstale/<espacio>/<llave>`),
  with the same envelope, which lives the policy plus `keepStaleMs` and never more than the lifetime cap.
  Only whoever passed `staleMs` reads it. The service counts both edges.
- The process's clock measures again, with today's policy and cap, and only shortens: a copy
  that that clock does not yet consider expired is not delivered, neither as current nor as expired (that
  process computes).
- Saving without `keepStaleMs` deletes the previous copy: otherwise, after turning the option off and on, something
  older than the last thing computed would be delivered.
- A large result uses a single file for both keys; the file cleanup does not delete it
  while either lives, and `evict` deletes both.

What is assumed: if the policy or the cap changes **after** saving, the process's clock measures the
new edge, as happens in main with any policy change. It costs: a small result
saved with the option occupies two entries, and each save makes one more operation on the cache.

Tests (in the shared suite, with the three adapters and the test's clock): a lagging
process does not receive what is expired as current; with `staleMs` it does not receive it unmarked; it does not receive it
past its cap; lowering the lifetime cap after saving cuts what is expired; the copy does not live longer than
the lifetime cap; saving without `keepStaleMs` deletes the copy; the file of a large result. And in
the app, a lagging instance with the option, after turning it off, through the queue and through prewarming.

### 2. The refresh never ran above the warning threshold (serious, of the phase)

The refresh was queued without `confirmRead` and with the reader's origin. In a connection with a warning
threshold, if the estimate reached it, it always ended in `read_confirmation_required`: it
saved nothing, and readers received `refresh: "started"` once a minute until passing the cap.
The done condition says "it refreshes it in the background". The team decided it runs without
confirming, like prewarming (above, "Team decisions"). It is one line in the engine
(`unattended` also with `cache: "refresh"`), `stale.unconfirmedReads` on the dataset card and the
warning on screen (`StaleWarnings`, `staleNotices`). Tested with a source that runs whole and
with one that launches jobs in server mode (there whoever drives the session asks for confirmation),
and the warning, with a walk: it is not there with the option off or without a threshold, and appears on checking it.

### 3. The queue: refreshes delayed people and had no cap (serious, of maintenance)

The queue takes what is pending by arrival order, without looking at whose it is or which connection, and a
whole query per task call. Reproduced: with six expired keys read by one
person, another's long query, **in another connection**, finished on the seventh call. In main
the same happens with six long queries asked for by hand (it is of task 24); what was new was getting there
only by reading. And the approved proposal said that with the queue full the response would be `unavailable`:
it was not built.

- **Priority** (`claim`): in each family, what a person asked for is taken before
  refreshes. A refresh has nobody waiting.
- **Cap** (`enqueue`): a connection admits at most `QUERY_QUEUE_MAX` refreshes queued or
  running (at least one; with zero the option would deliver what is expired without ever refreshing it). Counting and
  inserting go in a transaction, under the lock of the connection's row (`for no key update`,
  the same as the place share-out, ADR 0034), with 250 ms of wait at most. Without a new environment
  variable and without a migration. Past the cap: `refresh: "unavailable"`.

With two real processes, 16 reads at once of 16 keys and a cap of 3: three rounds, three
jobs in each. Without the lock, the same run left 10.

It stays as it is, by design: a running refresh occupies a place of its connection like any
long query, and one person's refreshes delay another's (who keeps receiving what is
expired, marked).

### 4. Form 3 run through the queue (a test that was missing)

The conversion 3 → 4 was only tested on `readStoredRequest`, with an object built by hand. Now
there is a row with `request_version = 3` and the sealed body as main's `submitQueryJob` wrote it,
run through the queue: it runs with what was accepted, leaves its result and is not a refresh.

### What was checked and did not fail

- **With real processes:** ten reads at once in two processes leave a single job (one
  `started`, nine `pending`). With `kill -9` to the process that was refreshing, mid-query: the
  readers receive `pending` until its claim expires, the task call closes the job as
  interrupted, the cache claim expires on its own in 15 seconds, and the next refresh
  computes. The key is not left blocked.
- **While the refresh waits in the queue:** if whoever received what was expired loses `query.edit` or
  leaves the space, or the dataset is deleted, the job fails without touching the source. If a
  new version is published, it runs the old text and saves under the key of the old version: the new one does not
  receive it.
- **The key:** the refresh builds its key on running, with the access decision of that moment; the
  only thing it brings from outside are the limits, sealed, and the content ones are compared.
- **Migration 0033**, the editor's catalog (route, autocomplete and error), the es/en texts and
  the colors: no findings.

### The defenses broken on purpose

On the PR's code, 15, one at a time: delivering what is expired without `staleMs`; without a cap of its own; without looking at
the lifetime cap on what is expired; what is expired without a mark; prewarming receives it; turning off the option does not
cut; delivering without someone to refresh; queueing without the unique index; without the prior look; the refresh
computes with another's claim; the refresh runs like a common long query; it saves with the
job's limits; turning on on serverless with a source of jobs; the catalog without seeing the whole
connection; the catalog without `query.edit`. Fourteen gave red. **One survived:** no longer looking at
the lifetime cap on what is expired made nothing fail, because the entry's deadline in the adapter
covered it. Now it has its test (lowering the lifetime cap after saving).

On the fixes, all with red: in the cache, not looking on the copy at the lifetime cap, its own
cap or whether this clock considers it expired; that the entry lives `keepStaleMs` longer; not deleting the previous
copy; that the cleanup does not look at the copy; that `evict` does not delete it; that the copy lives without a lifetime
cap. In the queue, removing the new order; not counting; counting without the lock; moving the cap by one;
counting those of the whole installation. In the threshold, asking for confirmation again; that the card does not
say there is a threshold; that the warning comes out with the option off, or without a threshold; that the screen does not
show it; and that the form does not tell the warning that the option is on (red in the
walk).

The reproductions with real processes were run by hand and did not stay in the repo: they launch
processes with `tsx` and wait 15 real seconds for a claim to expire. What they assert is looked after by
the tests with two pools of connections.

### Minor ones (not fixed here)

1. The refresh runs the same if between asking for it and running it the option was turned off or another version published:
   one query extra to the source, which serves nobody.
2. The history does not tell a refresh from a run by the person (it carries their origin), nor does it mark
   that a delivery was of what is expired.
3. A long query with the same limits as a reader shares its key but does not take the
   claim (ADR 0041): it can compute alongside a refresh. "At most one computation per key" holds
   between readers and refreshes.
4. In `result-cache-stale.ts`, "el lector espera al refresco" uses a real 30 ms wait: with the
   machine loaded it passes without having tested the wait.
5. In the app no test looks after the reader's own cap (the copy's deadline in the
   adapter covers it); the `platform` suite looks after it.
6. The walks wait 1.3 real seconds for a one-second policy to expire. It is a minimum,
   not a deadline: it does not fail because of slowness.
7. With a connection's refresh queue full, each expired read of a key without a refresh
   again checks the request, seals it and takes the connection's lock to receive
   `unavailable`. And a refresh that waits a long time in the queue (see "What is assumed") has no deadline
   of its own while nobody takes it.
8. Changing a dataset's policy does not invalidate what is saved: lengthening it counts as current what had already
   expired under the previous one (it was so before this task).
9. One person's refreshes delay another's, and a running refresh occupies a place of its
   connection. Measure it in task 24.

The suites, after the review: the one of what is expired in `platform` has 27 cases per adapter (there were 20), and
the app's, 43 per adapter (129 with the three).

What the PR left in "What remains open": the cap with the full queue was built; the quotes of
autocomplete and what it does not read (commas in `FROM`, subqueries, CTE) is minor; showing `stale` in
pages is F2's; measuring the cost of refreshes is task 21's; and the refresh that had already
launched its job at the source and discards what was computed is minor.

## Note of 27-Nov-2026 (ADR 0183)

The refresh of the expired result received by whoever only sees a page is authorized by that page, like its
read: the page travels in the queue's request, which goes up to form 5 (`page`; 4 is read
without a page, the most closed), and the engine checks again on running that the page's published version
declares the dataset. Before it came out `unavailable` and nobody refreshed it.
