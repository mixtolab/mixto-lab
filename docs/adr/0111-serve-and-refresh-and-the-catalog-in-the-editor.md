# 0111. Stale-while-revalidate, the catalog in the editor and the connection's default policy

Phase and task: F1

Date: 2026-11-22. Status: accepted, reviewed. Task 31 of F1 (N3). It has its own review: it touches
`apps/web/src/server/query-run.ts` and `query-run-cache.ts` (the engine and data output,
`docs/templates/sensitive-routes.md`). Anything marked as a proposal was not requested.

**Contracts approved by the team.** On 22-Nov-2026 the team approved the cache's new promise, as
proposed (below, "The promise"). It changes the one [ADR 0041](0041-result-cache.md) left ("it never
serves an expired result"), which requires team approval. The team approved **only** that promise. The
proposal's other decisions were made by the orchestrator, not the team: migration 0033 (with the change
that "at most one pending refresh per key" is enforced by a partial unique index on `query_job`, not a
marker in the cache), refreshing through the long query queue, rejection for `async_jobs` sources under
serverless and the access bar for the editor's catalog.

## Team decisions

- **22-Nov-2026, the promise.** The cache never serves expired results, except to a dataset that opted
  in with "serve and refresh": flagged, with its own cap of 1 second to 7 days, under the same key, and
  recomputed in the background one at a time per key. Off by default. The installation's lifetime cap
  still applies. An invalidation, a new version or a permission change immediately stops serving stale
  results.
- **22-Nov-2026, the warning threshold (it came out of the review).** In a connection with a warning
  threshold ([ADR 0090](0090-run-history-and-estimate.md)), a stale refresh runs **without asking for
  confirmation**, like prewarming: it is flagged in the history (`read_unconfirmed`) and audit log
  (`query_run.read_unconfirmed`), attributed to whoever received the stale result. When the option is
  turned on for a dataset of a connection with a threshold, the screen warns that refreshes do not ask
  for confirmation (es/en). Manual runs still require confirmation.

The task asked for three things: the editor autocompletes tables and columns from the connection's
catalog, the connection's default cache policy is set on screen, and a dataset with "serve and refresh"
returns stale results flagged and refreshes them in the background.

## The promise

The cache does not serve expired results, **except to a dataset that turned the option on**. Then it
serves them flagged, within a cap, under the same [ADR 0041](0041-result-cache.md) key, and recomputes
them in the background one at a time per key. Each sentence, with its test:

1. **What is served and how it is flagged.** Without the option, everything works as before (tests
   unchanged). With it, if there is an expired entry under the same key but within the cap, `runQuery`
   returns it at once, without hitting the source or waiting for anyone. The API response still says
   `origin: "cache"`, with `ageSeconds` and `expiresAt` (already past), and adds `stale: boolean` and
   `refresh: "started" | "pending" | "unavailable" | null` (proposal). The union of `origin` does not
   change. In the editor, a "Previous result" strip says when it expired and what happened with the
   refresh. Published version only. Prewarming (`cache: "fill"`), the long query queue, drafts and ad
   hoc SQL never receive stale results.
2. **How stale.** A number of seconds per dataset, from 1 to 604,800 (7 days) (proposal). Off by
   default; on turning it on the screen proposes 1 hour. Past `expires + N` the request takes the normal
   path and waits. The installation's lifetime cap (`QUERY_CACHE_MAX_AGE_HOURS`) is still absolute:
   nothing older is served, expired or not. **Why a cap rather than "no cap":** if the refresh keeps
   failing (source down, permission lost), "no cap" would serve data of any age forever without anyone
   noticing; the cap forces a stated age tolerance and surfaces the real error once exceeded. With a
   `manual` policy or no cache, the option does nothing.
3. **Never someone else's data.** Stale results are looked up by the same key: the fingerprint with the
   access decision, the connection and its state, the dataset and its version, the limits, the
   generations. There is no separate key or "the last entry of the dataset". The access decision and
   `query.edit` are evaluated on every request, before looking.
4. **Who refreshes, and how many at once.** A query of the long query queue ([ADR
0034](0034-cancellation-queue-and-concurrency.md)), attributed to whoever received the stale result,
   with the same values and the **same limits** it ran with (time is part of the key). It is durable: it
   works on serverless. The access decision is re-evaluated at run time.
   - **At most one pending refresh per key, across all instances:** enforced by the database with a
     partial unique index on `query_job.refresh_key` while the job is queued or running. A second,
     colliding one gets `pending`. There is no separate marker in the cache.
   - **At most one computation per key at a time:** when it runs, the job takes the same owned claim of
     [ADR 0075](0075-the-cache-claim-has-an-owner.md) that `serve` uses (`ResultCache.refresh`). If
     someone else is computing (another refresh, or a reader past the stale window), it neither computes
     nor waits, and ends successfully: it must not block the connection slot it already holds. A reader
     past the cap computing inline waits on that same claim.
   - **At most `QUERY_QUEUE_MAX` pending refreshes per connection** (review): counted and inserted under
     the connection row lock. Past the cap the response is `refresh: "unavailable"` and the stale result
     keeps being served. And in the queue, what a person asked for is taken before any refresh.
   - **At most one refresh per key per minute** (`REFRESH_COOLDOWN_MS`, proposal): after one finishes,
     however it ends, no other for the same key is launched until the minute passes. It is a rate limit,
     not a safety mechanism: without it, a down source would get one attempt per reader. If it is off,
     refreshes happen a bit sooner or later; nothing is ever lost or damaged. Meanwhile the response
     says `refresh: "unavailable"` and the stale result keeps being served.
   - The other limit: the per-connection slot (`query_slot`, ADR 0034). The refresh is just another long
     query; it does not bypass the connection's cap.
5. **If it fails, is slow or dies.** Failure: nothing is saved, it appears as a failed run in the
   history and the stale result keeps being served up to its cap. Exceeding its deadline: cut by time,
   same as failing. Dying halfway: the queue closes the job (marked failed as interrupted), the claim
   expires on its own in 15 seconds, and the next reader of the stale result, after the minute, launches
   another. The old entry stays as it was until `store` saves a new one. Everything it saves goes
   through `store` ([ADR 0109](0109-the-cache-is-dated-at-the-start-in-one-place.md)): timestamped at
   the start, without saving what has already expired.
6. **Invalidate, version, permission.** A manual invalidation (task 19), a new version, moving the
   dataset, changing the connection or its secrets, the limits, the values, the permission or the access
   policy changes the key: stale results under the previous key are not served. Turning the option off,
   or setting "no cache", stops serving them from the next request (the current setting decides).
   Turning it on revives nothing: an entry only lives longer if it was saved with the option on.

## How it is built

- **`@mixto/platform`** (`result-cache.ts`): `ServeRequest.staleMs` (tolerance: serving stale data is
  the caller's explicit decision, as ADR 0109 requires), `ServedResult.origin: "stale"`, `keepStaleMs`
  (how much longer a saved entry lives in the adapter), and `refresh()`, which takes the owned claim and
  reuses `leader`. The suite `testing/result-cache-stale.ts` runs against the cache in memory, in
  Postgres and in Redis, with the test's clock.
  - **Point 1 of [ADR 0109](0109-the-cache-is-dated-at-the-start-in-one-place.md) does not change**
    (review; the PR had changed it to "remaining time plus `keepStaleMs`"). The entry lives in the
    adapter for its policy's remaining time, with or without the option. Saving with `keepStaleMs`
    additionally leaves **a copy under another key** (`qstale/…`), which lives `keepStaleMs` longer and
    is read only by callers who asked for stale results. The reason is in "Changes from the review". The
    other change's suite passes as is. Something born expired is still not saved.
  - A writer that saves for others without receiving stale results (prewarming) passes `keepStaleMs`
    without `staleMs`: it saves for those who do serve them, but it computes (a bug during construction
    served stale results to prewarming; the prewarming test pins it).
- **Migration 0033** (`0033_cache_stale_and_refresh`): `dataset.cache_stale_seconds` (integer, 1 to
  604,800, empty = never) and `query_job.refresh_key` with the partial unique index
  `query_job_refresh_pending_idx` and the lookup index `query_job_refresh_idx`. Plain columns: no stored
  document changes. No existing row changes.
- **The queue's sealed request goes up from form 3 to 4** (`QUERY_JOB_REQUEST_VERSION`): it carries
  `refresh: { key, keyLimits }` for refreshes. A form 3 reads as "not a refresh", and form 3 does not
  allow the field. The `query-jobs.test.ts` test pinning version 3 changed to 4.
- **The refresh saves under the key of whoever received the stale result.** The job's content limits
  (rows, result bytes and bytes read) must match the key's; time does not count, because a time cutoff
  is an error, never a partial result. If the installation changed those limits between request and
  execution, nothing is saved (`limits_changed`).
- **A source that launches jobs (`async_jobs`) on serverless:** the queue checks the cache on the call
  that launches the job and never saves (ADR 0041, integration with task 11). A refresh there would
  incur cost at the source without refreshing anything. The option is rejected when turned on
  (`stale_not_available`) and `runQuery` does not serve stale results even if the column is set. In
  server mode it works.
- **Who refreshes:** `QueryRunDeps.refresh` (the app builds it with `submitRefreshJob`). Without it, no
  dataset serves stale results.

## The catalog in the editor

A read-only route, `GET /api/w/[slug]/connections/[id]/catalog/hints`, reads the **saved** catalog
snapshot (it never hits the source) and returns tables matching what was typed and the columns of tables
the query already names. The catalog currently requires `connection.manage`; the editor needs it with
`query.edit`, so **it requires `query.edit` and seeing the whole connection**
(`hasFullConnectionAccess`, the same bar as drafts and publishing). A connection with a row rule or a
protected column class gives no table or column names to anyone who does not see all of it, neither in
the response nor in errors. There is no new permission (ADR 0006's contract does not change).
Autocomplete (tables after `FROM`/`JOIN`, columns by alias or from the named tables) is a pure function
in `lib/sql-autocomplete.ts`.

## The connection's default policy

The route existed (ADR 0041). Now the connection screen shows it: which policy applies and where it
comes from, with a form to set or remove it. It is the dataset's form, extracted
(`components/cache/policy-fields.tsx`). No migration.

## What is assumed, and what happens if it fails

- **It is assumed that the cache is shared between instances** (Postgres or Redis) so the refresh claim
  coordinates them. With `CACHE_DRIVER=memory` there is a single instance, which the configuration
  already requires. If it fails, two instances would compute the same thing: one extra query.
- **With the connection's refresh queue full, the response is `refresh: "unavailable"`**, as proposed.
  The PR had not built it (`submitRefreshJob` did not check the queue); the review did: see "Changes
  from the review", point 3. Meanwhile the stale result keeps being served up to its cap.
- **The queue accumulates one job per distinct key:** different parameter values or limits each have
  their own key (and refresh), up to the connection's pending-refresh cap.
- **The app's clock does not go backwards**, as in ADR 0109. If it did, the saved date would be now and
  at worst it is recomputed. Since the review this also holds with the option on: a lagging or backward
  clock no longer passes off expired results as fresh.
- **A refresh can wait a long time in the queue** (review). Since user requests are taken first, with
  long queries arriving nonstop a refresh may wait a good while. Meanwhile readers get `pending` and the
  refresh holds one of its connection's slots. Nothing is lost: the stale result keeps being served up
  to its cap and past it the reader computes on the direct path, without the queue.
- **It is assumed that the connection row lock is released within 250 ms** when counting refreshes. If
  not (another process is allocating slots or changing the connection), the refresh is not queued, the
  response is `unavailable`, and the next reader requests it again. Nothing is lost.
- **A refresh whose source job was launched in an earlier call** (`ticket`) does not save to the cache
  (`cache: "off"`, ADR 0041): this can only happen in server mode after a process restart. The computed
  result is discarded; nothing is lost or damaged.
- **A refresh in flight at invalidation** saves under the previous key: nobody sees it. A refresh still
  queued at invalidation runs afterwards, reads the new generations and saves the new result, which is
  correct.

## How it is tested

- `platform/src/testing/result-cache-stale.ts` (27 cases per adapter since the review, with the test's
  clock): memory, Postgres and Redis. Without `staleMs` expired results are never served; with it,
  flagged, without computing or claiming, up to `expires + staleMs` (even when the adapter keeps the
  entry longer: the reader owns the boundary), within the lifetime cap; saved entries live `keepStaleMs`
  longer and ones born expired are not saved; `refresh` computes once, does not wait, releases its
  claim, does not save on failure or if it expired while computing, and a dead process's claim expires
  on its own.
- `apps/web/src/server/query-cache-stale.test.ts` (43 cases since the review, **with the three
  adapters**: Postgres with one database per instance, memory with a shared cache and Redis; 129 in
  total): each sentence of the promise, with two "processes" (two connection pools) and the real queue.
  It includes a refresh in flight at invalidation (with the source held), one that exceeds its deadline,
  a jobs source in server mode and the route with its strict schema.
- `catalog-hints.test.ts`, `sql-autocomplete-catalog.test.ts`, `catalog-hints-client.test.ts`: the
  editor's catalog, with the database (an editor with a row rule or column class gets not a single name,
  neither in the response nor in errors) and without it (autocomplete).
- `schema.test.ts` and `migration-0033.test.ts`: the two constraints, the unique index and the migration
  on a database with data.
- Walkthroughs: `editor-catalogo-y-cache-conexion.spec.ts`, `servir-y-refrescar.spec.ts` and
  `servir-y-refrescar-serverless.spec.ts`.

**Defenses removed one at a time** (not committed): 20 changes. All 20 make some test fail. Three
survived the first time and each got a new test: the reader's acceptance boundary was masked by the
entry's TTL in the adapter; the job's remaining deadline coincides with the reader's on the first run,
so using a different key went unnoticed; and what the queue saves was masked by what prewarming had
left.

| Defense removed                                                    | Tests that fail |
| ------------------------------------------------------------------ | --------------- |
| Not delivering what is expired                                     | 21              |
| The lifetime cap on what is expired                                | 1               |
| The reader's acceptance boundary (`<=`)                            | 3               |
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

For the catalog: without requiring full connection visibility 2 tests fail; without `query.edit`, 1.

## Proposals (not requested)

`stale` and `refresh` in the response; the cap of 1 second to 7 days; the one-minute cooldown;
`ResultCache.refresh`; `keepStaleMs`; form 4 of the queue's request; the lookup index
`query_job_refresh_idx`; the route `GET .../catalog/hints`; the shared policy form.

## For the tasks that follow

- Anyone adding another write path (an F4 scheduled refresh, say) goes through `store` and, if saving
  for consumers of stale results, passes the dataset policy's `keepStaleMs`.
- **F2 (pages):** a page reading a dataset with the option receives `stale: true` and its `refresh`; it
  has to show it (the editor strip is the reference).
- **Serving stale results to prewarming** is forbidden by a test: do not change it without a decision.
- Task 21 (measurement): measure the cost of refreshes with many datasets expiring at once.

## Changes from the review

An independent review on 22-Nov-2026 (Fable 5.2, high effort), on another change. Four serious findings,
all fixed with a test that fails without the fix. Codex did not review this PR (its review failed for
lack of quota): there were no threads to check.

**Main's tests on the PR's code.** Main's version of each test file the PR changed was run against the
PR's code. Four fail, all declared in the PR and intentional: `query-jobs-access.test.ts` "la consulta
guardada lleva la versión de su forma" and `query-jobs.test.ts` "la forma 3 de la consulta guardada
lleva lo aceptado; la 2 se lee sin confirmación" (they expected form 3; it is 4), and `schema.test.ts`
"se pueden correr de nuevo sin efecto" and "varias instancias pueden migrar a la vez sobre una base
vacía" (they expected 27 migrations; there are 28). Those of `datasets-ui`, `dataset-client` and the two
of the result cache pass completely with main's version.

### 1. The clock: expired results came out as fresh and unflagged (serious, phase-level)

With the option, the entry lived in the adapter for its policy **plus** the stale cap. The boundary
between fresh and expired then existed only in each process's comparison against its own clock. Before
this task it was also enforced by the entry's TTL in the adapter, which the cache service measures
identically for all instances (ADR 0075 and 0097).

Reproduction: an adapter with its own clock, a writer on that clock and a reader two minutes behind.
Saved with `keepStaleMs`, the policy elapses, and a reader **without** `staleMs` gets `origin: "cache"`
with the expired result. Saved without `keepStaleMs` (main's behavior) it is a cache miss. In the app: a
lagging instance served expired results as fresh to a dataset that had just turned the option off, to
the long query queue and to prewarming's "already fresh" check; with the option on it served them
unflagged. It breaks sentences 1 and 2 of the promise. The stale suite missed it because it builds the
adapter and cache with a single clock.

Fix (`result-cache.ts`), without touching the `Cache` contract or migrating anything:

- The regular entry again lives for its policy's remaining time, with or without the option. Readers who
  did not ask for stale results read only that key, so they find nothing past its policy, whatever their
  process's time. For those not using the option, everything is as in main.
- Whoever saves with `keepStaleMs` leaves besides a copy in another key (`qstale/<espacio>/<llave>`),
  with the same envelope, living for the policy plus `keepStaleMs` and never beyond the lifetime cap.
  Only callers passing `staleMs` read it. The service measures both boundaries.
- The process clock measures again, with the current policy and cap, and only shortens: a copy that
  clock does not yet consider expired is served neither as fresh nor as stale (that process computes).
- Saving without `keepStaleMs` deletes the previous copy: otherwise, after toggling the option off and
  on, something older than the last computation would be served.
- A large result uses one file for both keys; file cleanup does not delete it while either is alive, and
  `evict` deletes both.

Assumption: if the policy or cap changes **after** saving, the process clock measures the new boundary,
as in main for any policy change. Cost: a small result saved with the option takes two entries, and each
save makes one more cache operation.

Tests (in the shared suite, with the three adapters and the test's clock): a lagging process does not
get expired results as fresh; with `staleMs` it does not get them unflagged; nor past their cap;
lowering the lifetime cap after saving cuts stale results; the copy does not outlive the lifetime cap;
saving without `keepStaleMs` deletes the copy; a large result's file. And in the app, a lagging instance
with the option, after turning it off, via the queue and via prewarming.

### 2. The refresh never ran above the warning threshold (serious, phase-level)

The refresh was queued without `confirmRead` and with the reader's origin. In a connection with a
warning threshold, if the estimate reached it, it always ended in `read_confirmation_required`: nothing
was saved, and readers got `refresh: "started"` once a minute until exceeding the cap. The done
condition says "it refreshes it in the background". The team decided it runs without confirmation, like
prewarming (above, "Team decisions"). It is one line in the engine (`unattended` also with
`cache: "refresh"`), `stale.unconfirmedReads` on the dataset card and the on-screen warning
(`StaleWarnings`, `staleNotices`). Tested with a source that runs synchronously and one that launches
jobs in server mode (there the session driver asks for confirmation), and the warning with a
walkthrough: absent with the option off or no threshold, shown when the option is checked.

### 3. The queue: refreshes delayed users and were uncapped (serious, maintenance-level)

The queue takes pending items in arrival order, regardless of owner or connection, one whole query per
task call. Reproduced: with six expired keys read by one person, another's long query, **on another
connection**, finished on the seventh call. In main the same happens with six manually requested long
queries (that belongs to task 24); what was new was getting there just by reading. And the approved
proposal said that with a full queue the response would be `unavailable`: that was not built.

- **Priority** (`claim`): within each family, user requests are taken before refreshes. Nobody is
  waiting on a refresh.
- **Cap** (`enqueue`): a connection allows at most `QUERY_QUEUE_MAX` refreshes queued or running (at
  least one; with zero the option would serve stale results and never refresh them). Counting and
  inserting happen in one transaction, under the connection row lock (`for no key update`, as in slot
  allocation, ADR 0034), waiting at most 250 ms. No new environment variable, no migration. Past the
  cap: `refresh: "unavailable"`.

With two real processes, 16 concurrent reads of 16 keys and a cap of 3: three rounds, three jobs each.
Without the lock, the same run left 10.

By design, unchanged: a running refresh occupies a connection slot like any long query, and one person's
refreshes delay another's (who keeps receiving the stale result, flagged).

### 4. Form 3 run through the queue (a test that was missing)

The 3 → 4 conversion was only tested on `readStoredRequest`, with a hand-built object. Now there is a
row with `request_version = 3` and the sealed body as main's `submitQueryJob` wrote it, run through the
queue: it runs with what was accepted, leaves its result and is not a refresh.

### What was checked and did not fail

- **With real processes:** ten concurrent reads in two processes leave a single job (one `started`, nine
  `pending`). With `kill -9` on the refreshing process mid-query: readers get `pending` until its claim
  expires, the task call closes the job as interrupted, the cache claim expires on its own in 15
  seconds, and the next refresh computes. The key does not stay blocked.
- **While the refresh waits in the queue:** if whoever received the stale result loses `query.edit` or
  leaves the space, or the dataset is deleted, the job fails without touching the source. If a new
  version is published, it runs the old text and saves under the old version's key: the new one does not
  receive it.
- **The key:** the refresh builds its key at run time, with that moment's access decision; the only
  external inputs are the sealed limits, and the content limits are compared.
- **Migration 0033**, the editor's catalog (route, autocomplete and error), the es/en texts and
  the colors: no findings.

### The defenses broken on purpose

On the PR's code, 15, one at a time: serving stale without `staleMs`; without its own cap; ignoring the
lifetime cap on stale results; stale without a flag; prewarming receiving it; turning off the option not
cutting it; serving with nobody to refresh; queueing without the unique index; without the prior check;
the refresh computing over another's claim; the refresh running as an ordinary long query; saving with
the job's limits; enabling on serverless with a jobs source; the catalog without full connection
visibility; the catalog without `query.edit`. Fourteen went red. **One survived:** ignoring the lifetime
cap on stale results broke nothing, because the entry's TTL in the adapter covered it. Now it has its
own test (lowering the lifetime cap after saving).

On the fixes, all with red: in the cache, not checking on the copy the lifetime cap, its own cap or
whether this clock considers it expired; the entry living `keepStaleMs` longer; not deleting the
previous copy; cleanup ignoring the copy; `evict` not deleting it; the copy living without a lifetime
cap. In the queue, removing the new ordering; not counting; counting without the lock; shifting the cap
by one; counting the whole installation. For the threshold, asking for confirmation again; the card not
saying there is a threshold; the warning showing with the option off or without a threshold; the screen
not showing it; and the form not telling the warning that the option is on (red in the walkthrough).

The real-process reproductions were run by hand and not committed: they launch processes with `tsx` and
wait a real 15 seconds for a claim to expire. What they assert is covered by the two-connection-pool
tests.

### Minor findings (not fixed here)

1. The refresh runs anyway if, between request and execution, the option was turned off or another
   version published: one extra source query that serves nobody.
2. The history does not distinguish a refresh from a user run (it carries their origin), nor does it
   flag stale deliveries.
3. A long query with a reader's limits shares its key but does not take the claim (ADR 0041): it can
   compute alongside a refresh. "At most one computation per key" holds between readers and refreshes.
4. In `result-cache-stale.ts`, "el lector espera al refresco" uses a real 30 ms wait: on a loaded
   machine it passes without having tested the wait.
5. No app test covers the reader's own cap (the copy's TTL in the adapter masks it); the `platform`
   suite covers it.
6. The walkthroughs wait a real 1.3 seconds for a one-second policy to expire. It is a minimum, not a
   deadline: slowness does not make it fail.
7. With a connection's refresh queue full, every stale read of a key with no refresh re-checks the
   request, seals it and takes the connection lock just to get `unavailable`. And a refresh waiting long
   in the queue (see "What is assumed") has no deadline of its own until someone takes it.
8. Changing a dataset's policy does not invalidate saved entries: lengthening it treats as fresh what
   had already expired under the previous one (already so before this task).
9. One person's refreshes delay another's, and a running refresh occupies a connection slot. Measure it
   in task 24.

The suites, after the review: the `platform` stale suite has 27 cases per adapter (there were 20), and
the app's, 43 per adapter (129 across all three).

What the PR left in "What remains open": the full-queue cap was built; autocomplete's quoting and what
it does not parse (commas in `FROM`, subqueries, CTEs) is minor; showing `stale` in pages is F2's;
measuring refresh cost is task 21's; and the refresh whose source job was already launched and discards
its result is minor.

## Note of 27-Nov-2026 (ADR 0183)

The refresh of a stale result received by a page-only viewer is authorized by that page, like their
read: the page travels in the queue request, which goes up to form 5 (`page`; form 4 reads as having no
page, the most restrictive), and at run time the engine re-checks that the page's published version
declares the dataset. Before, it came out `unavailable` and nobody refreshed it.
