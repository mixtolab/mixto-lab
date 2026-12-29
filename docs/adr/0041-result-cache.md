# 0041. Result cache: key, policies, shared wait and large results

Date: 2026-11-18. Status: the builder's proposal, cold-reviewed on 2026-11-18 (see
"Changes from the review", at the end), pending the team's approval. Task 10 of F1. What is
marked as a proposal was not asked for.

What was asked: the query engine's cache, with its key, four policies (no cache, for a
duration, until a time of day, manual), shared wait between instances, compression and
large results to file storage. It is finished when twenty simultaneous requests
produce a single query with two instances. And it has to meet the cache rules
of the data access contract (ADR 0032).

## Decision

### Where each piece lives

- **`@mixto/core`:** the policy (`cache-policy.ts`): its shape, its validation and which one governs.
- **`@mixto/query`:** when a result expires (`cache-expiry.ts`), because "until a time of
  day" needs the time zone and the calendar the analyzer already uses.
- **`@mixto/platform`:** the storage and the wait (`createResultCache`). It does not know what a
  result is: it saves a JSON value under a key the caller builds. It uses F0's cache and file
  adapters (ADR 0012): it adds no dependency, and works with any
  adapter that passes the conformance suite.
- **`apps/web`:** the key and what is saved (`query-cache.ts`), step 5 of the engine
  (`query-run-cache.ts`) and choosing the policy (`cache-settings.ts` and its routes).

### The key (rules of ADR 0032)

The SHA-256 summary of: the space, the connection, the dataset, the number of its version, the fingerprint
of the query, the four limits it runs with, the state of the connection and the invalidation
generations. It meets the contract's three rules:

1. **It carries the whole fingerprint** (`queryFingerprint`: values, context variables used and the
   access decision of the requester, by scope and not by person), plus the dataset and its version.
   It removes nothing and does not build the access part on its own. It adds the following:
   - the **connection**, because `updateDataset` moves a dataset without changing its version;
   - the **state of the connection** (connector, version of its data, data that are not secrets and
     a fingerprint of the sealed secrets, without opening them, which the vault gives): changing where
     a connection or its credential points changes the key, without hooking anything into
     `updateConnection`; the name does not count (the secrets, since the review);
   - the **four limits**: a result cut to fewer rows does not serve whoever asks for more;
   - the invalidation **generation** (below).
2. **Only what `executeQuery` returns** with that same decision is saved: columns (with
   `masked`, which ADR 0038 asks for) and already filtered rows. Never raw rows.
3. **The decision is taken on each request, before searching**: `runQuery` computes the access
   decision and the fingerprint before step 5. A change of policy or of values changes the key on the
   following request; there is no need to invalidate to be correct.

**What goes into the cache:** only the published version of a dataset. A draft and a loose
query (free SQL) run as before, after `assertFullConnectionAccess` (proposal): whoever edits
wants to see what they wrote, and free SQL does not go through a decision that can be shared.

### The four policies

They are chosen per dataset, with a default value per connection and another per installation
(`QUERY_CACHE_DEFAULT_SECONDS`, by default 0). The dataset's governs; if it has none, its
connection's; if neither, the installation's. **Without any, there is no cache: everything as before.**

| Policy     | Valid                                                  |
| ---------- | ------------------------------------------------------ |
| `none`     | Never: it always queries the source                    |
| `duration` | N seconds since it was saved (from 1 second to a year) |
| `daily_at` | Until the next time the space's clock marks `HH:MM`    |
| `manual`   | Until someone invalidates it, with a life cap          |

- **Today's policy decides.** Each result saves when it was saved, and its validity is measured on
  reading it with the policy in force at that moment. Shortening it immediately expires what would
  no longer be valid; setting "no cache" stops serving it (proposal).
- **`daily_at` and time changes.** A time that does not exist that day expires when the
  clock's jump ends, at the first time that exists afterwards (with a jump from 02:00 to 03:00, the
  02:30 ones expire at 03:00; the team decided it on 19-Nov-2026, and the fix did it); one
  that happens twice counts on the first if it did not pass, and if not on the second. The zone is that of the
  space (`workspace.timezone`); nothing is fixed.
- **Life cap (`QUERY_CACHE_MAX_AGE_HOURS`, 720 by default).** Nothing lives longer than this, not even
  with `manual`: what nobody invalidates does not accumulate forever (proposal).
- **Where it is saved:** plain columns `cache_policy`, `cache_seconds` and `cache_daily_at` in
  `dataset` and in `connection` (migration 0024, before 0022; see "Integration with tasks 11 and 17"), not a document: they are three pieces of data the database
  checks with a constraint, and there is no shape to change. Empty means "inherits".
- **Changing it** leaves a `dataset.updated` or `connection.updated` in the audit log, with its before and
  after. Routes: `GET` and `PUT /api/w/[slug]/datasets/[id]/cache` and `.../connections/[id]/cache`.
  The editor shows it in the Cache tab, with which one governs and where it comes from. Asking to change it is
  `query.edit` (dataset) or `connection.manage` (connection).

### Invalidating

The cache does not delete by prefix, so invalidating is changing a **generation**: a random value
per scope (space, connection or dataset) that goes inside the key. What was saved with the
old generation is left without a key that finds it and goes away by its expiry. A query that
had already left when it was invalidated saves with the old generation: nobody sees it. The generation
lives as long as the life cap plus an hour, so going back to the initial value revives nothing.
`invalidateQueryCache` is the function; **its routes, its audit and its screen are task 19's**.

### Shared wait between instances

Whoever does not find the result claims the key with `Cache.setIfAbsent` (new in the
cache's contract, with its case in the conformance suite): atomic in the database, also between
instances (a single `insert … on conflict … where vencido` statement). Whoever wins computes; the
others wait **looking at the cache** every 40 to 250 ms, without taking a connection or opening a
transaction (with a database lock, twenty waiting would exhaust the connection pool).

- Whoever wins **looks at the cache again** before computing: another may have finished just before.
- The claim **expires on its own** (15 s) and whoever computes **renews** it, only if it is still theirs (ADR
  0075): if their process dies, another takes it in seconds; a slow one is not robbed.
- If whoever computes **fails**, nothing is saved (an error is not shared) and the others claim
  again: one computes and the rest keep waiting, each with their deadline.
- Each wait has the **deadline of the query** (`limits.timeoutMs`, `timeout` error of the
  source) and the **signal** of whoever asked (cancel, 409): waiting for another counts as waiting for the
  source, and whoever leaves does not cut off whoever computes. If whoever was waiting takes the turn, they go to the source
  with what is left of that deadline, not with a new one: no request goes past its limit
  (since the review).
- Each request **authorizes, notes its own run** (`from_cache` and without `bytes_read`) and
  checks the schema (ADR 0038) with the saved columns: the cache does not hide a change in the
  source.
- **Nothing in the storage fails a query.** If reading, saving or claiming fails, it is noted and
  it goes on as if there were no cache.

### Compression and large results

The result is saved as JSON compressed with gzip (`node:zlib`, without dependencies). Up to
`QUERY_CACHE_INLINE_MAX_KB` (256 by default, already compressed) it goes in the cache entry, in
base64; from there on it goes to file storage (`qres/<espacio>/<huella>.json.gz`) and in the
cache only the reference remains, with its size and its SHA-256. The file is written first and
the entry after: an entry always points to something that exists. A file that is missing, changed
or does not decompress is **a cache miss, not data**: it is computed again. The hourly
cleanup deletes the files whose entry no longer exists (`pruneResultFiles`).

## Proposals (they were not asked for)

- Only the published version goes into the cache.
- Today's policy decides the validity of what is already saved.
- Life cap with `QUERY_CACHE_MAX_AGE_HOURS` (720 hours) and `QUERY_CACHE_INLINE_MAX_KB` (256).
- Invalidating by generation in the key, not by deletion.
- Improvement to the cache's contract: `setIfAbsent` (and, since ADR 0075, `renewIfOwner` and
  `releaseIfOwner`).
- Default value per installation as a number of seconds (`QUERY_CACHE_DEFAULT_SECONDS`),
  and not a whole policy.
- The response adds `expiresAt` (when what is saved expires) and the editor shows it.

## What it does not cover

- **Invalidating by hand** (routes, audit, screen) and **prewarming**: task 19. Today a
  manual policy is renewed by changing the version, the connection or with `invalidateQueryCache`.
- **Serving what expired while it is refreshed** (the plan's "serve and refresh"): it is not there. A
  refresh policy is needed, which task 19 or F4 will decide.
- **The interface of a connection's default policy:** the route is there; the connections
  screen does not show it yet.
- **A query with `{{now}}` hardly benefits:** `now` goes in the fingerprint with second
  precision and changes the key.
- **If whoever computes fails, the others take turns** to compute and fail. Each has their deadline,
  but a source that takes long to fail makes whoever comes behind wait. The error is not saved.
- **With `CACHE_DRIVER=memory` the wait is of that instance**, because that cache belongs to the process.
  The configuration already prevents using it with several instances.
- **A saved result can lose its file in a window of milliseconds** if the cleanup
  runs right between writing the file and the entry: it is computed again.

## For the review

The key gets a reinforced review (a badly built key shows one person's data to another).
What to look at: that `queryFingerprint` goes in whole (`query-cache.ts`, `queryCacheDigest`); that the
access decision is taken before `planCache` (`runQuery`); that there is no other path to the cache
without going through `runQuery`; and that what is saved is `toStored(result)` and nothing else.

## How it is tested

- `packages/core/src/cache-policy.test.ts`: shape, validation, columns and which one governs.
- `packages/query/src/cache-expiry.test.ts`: the four policies, the time of day in five
  zones and the time changes (jump forward and back, in America and in Europe). Since another change,
  also the edges of the jump forward, one of half an hour (Lord Howe) and a whole day that did not
  exist (Apia, 2011).
- `packages/platform`: `setIfAbsent` in the conformance suite (also twenty claims at
  once, a single winner, against Postgres) and `result-cache.test.ts` (29 after the review):
  compression, large ones to files (disk and an S3 service if there is `TEST_S3_*`), a damaged
  file, validity, life cap, twenty requests with two caches, failure of whoever computes, an
  orphan claim, deadline, cancellation, storage failures and file cleanup.
- `apps/web/src/server/query-cache.test.ts`, with the real database, two instances (two connection
  pools, two caches) and a fake source that counts queries:
  - **The condition:** twenty simultaneous requests from two instances produce a single query
    to the source and all twenty receive the same result; the control with "no cache" gives twenty.
  - **The four policies**, the inheritance dataset, connection, installation, and shortening the policy.
  - **Rules of ADR 0032:** a different scope does not share (four persons, four scopes); two
    with the same scope do; the wildcard is not the full list; a change of value, of region or
    of column class is seen on the following request; what is saved already comes filtered; without an access
    policy persons share and the fingerprint does not change; free SQL still asks for full
    access.
  - The new version, going back to a previous one, moving the dataset, changing the connection, the limits,
    the parameters, large ones to files, the cache down and whoever stops waiting.
- `apps/web/src/server/cache-settings.test.ts`, `lib/dataset-client.test.ts` and
  `components/datasets/datasets-ui.test.tsx`: choosing the policy, its permissions and its audit.
- `packages/db/src/schema.test.ts`: the constraint of the three columns.

## Changes from the review

Cold review in another session (2026-11-18), with the plan's reviewer model; the key, with the
reinforced review this ADR asked for. **The key held up:** no way was found for
two persons with a different scope, or the same one before and after a change of rule, to share
an entry. It was checked: the fingerprint goes in whole and with the access decision taken in the same
request; the key is built with `JSON.stringify` of fixed fields (no clashes from how it is written);
a parameter number that is not finite does not reach the fingerprint (the analyzer rejects it); the
version number is not reused (a version is not changed or deleted on its own, the database prevents it, and
it goes only with its dataset, whose identifier does not come back);
nothing outside `runQuery` reads the cache or the `qres/` files. The condition is truly
demonstrated (below, the defenses removed one by one).

What changed, each thing with its test written before, which failed without the fix:

1. **The connection's credential goes into the key.** The state of the connection did not change if
   only a secret was changed: with the manual policy, what the previous account answered
   was still delivered until the life cap (30 days), and manual invalidation does not exist until
   task 19. Today it is almost harmless (in Postgres the user, which does count, is readable data),
   but in a warehouse with a service account (task 15, already in main) or in an API with a token the
   credential decides what is seen. Now a fingerprint (SHA-256) of the secrets as they are
   sealed goes in, without opening them. The vault computes it (`sealedSecretsStamp` in `connection-vault.ts`),
   which is still the only module that reads that table (`connection-boundary.test.ts` requires it,
   which the first version of this fix broke), and `runQuery` passes it, which already uses it to
   open the connection; it is asked for only if the policy saves something. Since the sealing carries a
   random number, writing the same password again, or rotating the master key, also
   changes the key: it is recomputed once, which is the safe side. It changes a decision of the
   builder ("the state ignores the secrets"). Test: changing the password with
   `updateConnection` no longer serves what was saved (before it did).
2. **Waiting for another request counts in the query's time.** Whoever waited and then
   took the turn (because whoever computed failed or left) had their whole time again: a
   request could last twice `QUERY_TIMEOUT_SECONDS`, and in serverless mode that can go over
   the function's time. Now they go to the source with what they have left; `withinTime` accepts what was already
   spent and the error still says the whole limit. Test with two instances: whoever computes
   leaves at 800 ms and the other, with a 1500 ms limit, answered at 1975 ms; now it is cut
   on time.
3. **Each key reads only its file.** The entry followed the file reference it carried
   inside. The app only writes that of its key, so it was not an open path, but an
   entry that pointed to another space's file, with its size and its fingerprint, would have been
   delivered. Now it has to be the file of its key, or it is a cache miss.
4. **Tests of defenses that nothing covered** (they passed, but removing the defense made
   nothing fail): a changed file of the same length that decompresses fine (only the
   SHA-256 stops it), the claim `serve` puts expires on its own if whoever computes stops renewing it (the
   previous test planted the claim by hand), whoever wins the claim looks again before
   computing (built without depending on the clock) and lowering the life cap expires what was already saved.
5. **The clock jump said the way the code does it.** This ADR and the comment said that a
   time that does not exist "is valid from when the jump ends" (03:00); the code and its test ran it
   by the length of the jump (03:30). The review fixed the text, not the computation, and left
   it for the team. The team chose 03:00 on 19-Nov-2026 (decision 4 of another change), and the fix changed the computation and its test: now it expires when the jump ends, as the original
   text said.

**The defenses removed one by one**, without leaving them in the repo: 34 changes to the code (31 single and
3 in pairs), running the cache tests of `platform`, of `query` and of the app. 28 make
some test fail. The condition falls with each of its own: if the claim always wins, if
`setIfAbsent` overwrites a valid claim in Postgres or if whoever computes does not release it, the test of
the twenty requests with two instances fails. The parts of the key also fall (the fingerprint,
the access decision, the limits, the state of the connection and its secrets, the version, the
generations), the expiry and renewal of the claim, the second look, the deadline and the
signal of whoever waits, the SHA-256, today's policy, the life cap, what is born expired,
leaving drafts out, `from_cache` without bytes read and the discount of the time waited
(that of the secrets was repeated after moving its reading to the vault: without the fingerprint, the
test of the credential change falls).
The 6 that survive are double layers: the two looks at the signal (they survive alone, fall
together), pinning the file to its key and reading `names.file` (the same), the length of the file and the
decompressed size (the SHA-256 and the gzip check cover them) and that whoever waits looks at
the cache again (the claim and the second look cover it). The connection and the space in the key
are only detected by the test of the key by parts: the state of the connection covers them, whose
sealed secrets are unique, and the dataset, whose identifier does not repeat between spaces.

What the review leaves noted and did not change:

- **File store down.** If saving a large result fails, whoever computes delivers
  theirs and releases the claim without leaving an entry; those waiting take turns computing one by one
  (slower than without cache, and with a slow source some run out of time). It was not changed to
  saving it in the cache, which would put results of up to `QUERY_MAX_RESULT_MB` in `cache_entry`.
- **The claim does not look at who owns it** (fixed, it is no longer what is accepted). Renewing wrote
  over it and releasing deleted without comparing: if the claim of whoever computes expired, another took it, and
  on finishing the first deleted the second's claim. [ADR 0075](0075-the-cache-claim-has-an-owner.md)
  (decision 5 of the team in another change) adds to the contract `renewIfOwner` and `releaseIfOwner`,
  atomic, and the result cache renews and releases only if the claim is still its own.
- **An entry the app does not know how to read** (`fromStored` returns `null`, for example written by
  another version) is ignored but not replaced: until it expires, that key goes to the source without
  coordinating.
- **With `CACHE_DRIVER=memory` the invalidation generation can fall out of the cap of 10,000
  entries** before a result saved after invalidating; that result would be seen
  again. It only changes how new what is delivered is, never to whom.
- **The manual policy answers `expiresAt: null`** ("it does not expire by time"), although the life
  cap expires it; and a duration longer than the cap answers the date of the duration. It is what
  this ADR proposes; the real validity is governed by the cap.
- **The connection of the key comes from `resolve` and its state from another read**: if the dataset
  moves right between the two, that key mixes the two connections. Only that race produces it,
  and what is computed comes out the same from `resolve`'s connection.
- **The state of the connection is read before opening it.** If someone changes the connection while
  a request is in progress, what the new connection brings is left under the key of the previous
  state. With secrets it is not seen again: each time the connection is saved they are
  sealed again (random number) and the key no longer repeats. Without any secret, going back exactly to
  the previous data before the entry expires would serve it. It already happened before the
  review (and more, because secrets did not count); it is noted, it was not changed.

### For task 11 (long query queue), on merging with this one

(Resolved: see "Integration with tasks 11 and 17", further below.)

Another change also rewrites the block of `runQuery` this task touches. What it has to respect:

- **Its `stored` target does not say whether it is the published version.** As it is, it falls in the free
  SQL branch: it asks for full access (ADR 0032) and never goes into the cache. It has to carry whether it is the
  published one, take the access decision on running (with the actor read again) and use the
  same key, with `planCache`.
- **The connection's slot goes inside `fromSource`**, after the cache: only whoever computes
  takes it. If it is taken before, twenty equal requests occupy twenty slots, and with a
  slot brought by the caller (`request.slot`) a request that waits for another may be
  holding the slot the other needs to compute.
- **`QuerySuspended` inside the computation releases the claim** as if it had failed: those who
  were waiting would start another equal query. A suspended query should not go through the
  shared wait, or should save its result with the same key on finishing.
- **A long query's time is another**, and `timeoutMs` goes in the key: what the
  queue computes is not shared with what is asked inline. It is safe; if sharing is wanted,
  `timeoutMs` can be taken out of the key (a cut for time is an error, never a half result),
  but that decision is task 11's.
- **The result the queue saves for its job** (outside this cache) belongs to the access
  key of whoever asked for it: only that person collects it, or whoever goes through the same decision. If
  it is also saved in this cache, let it be with `planCache`, never with a key built apart.
- **The discount of the time waited** (point 2) uses `fromSource(since)`; the new block has
  to keep it.

### For the team

- Point 1 changes a decision of the builder: the credential now counts in the key.
- The clock jump: does it expire at 03:00 (when the jump ends) or at 03:30? Answered: the team
  chose 03:00 on 19-Nov-2026 (decision 4 of another change), and the fix did it. The hour
  that repeats in autumn stayed as it was.
- What the builder left for the team still stands: `setIfAbsent` in the cache's contract,
  "manual" without person-facing invalidation until task 19 (switching to "no cache" and
  back serves the same entry), and the unasked proposals.

## Integration with tasks 11 and 17 (2026-11-18)

Since this branch was built, the long query queue (task 11, another change,
ADR 0034) and files on the materialization store (task 17, another change, ADR 0040) went into `main`. All
three touch query execution. On merging them **a single cache and a single key**
remained (`planCache` and `queryCacheDigest`), whatever the path. The tests of the three tasks
still pass; below, what was decided and what is new.

### The connection's slot, inside `fromSource`

The engine takes the connection's slot (ADR 0034) **inside `fromSource`, after looking at the
cache**: only whoever computes takes it. A result from the cache takes no slot, and twenty
equal requests take one, not twenty (it is still the last thing before opening the session). What
is waited for a slot **does not count** in the query's time, as ADR 0034 asks; what
is waited for another request that computes the same **does count** (this task's review). The
two discounts add up in `fromSource(since)`. With `request.slot` (a slot the caller already
brings, the queue) another is not taken. Since the slot is taken after waiting for whoever computes, the
deadline of whoever waits now includes what whoever computes waited for their slot.

### The queue: it reads the cache on running and saves on finishing, with the same key

Decision, with what ADR 0034 ("the cache is looked at inside `runQuery` as always, on
running") and 0041 ("take the access decision on running and use the same key, with
`planCache`") say: **the queue uses the cache**, and does it through `runQuery`, the only path that runs.

- The saved query now says whether it is the published version (`StoredTarget.dataset.source`,
  ADR 0034, "Integration with the access contract"), so it goes in with its dataset and its version.
  The access decision is taken on running, with the requester read again (`prepareRun`), and goes into
  the key through the fingerprint, the same as by the direct path. A draft or a loose query
  through the queue does not go in, as through the direct one.
- **It does not join the shared wait.** The queue reaches `runQuery` with its slot already taken
  (`request.slot`): waiting for another that computes while occupying a slot could be holding the slot
  the other needs. Besides, a query of a source with `async_jobs` crosses calls and
  would release the claim on being suspended (`QuerySuspended`). So the queue **looks at the cache before
  going to the source** (`peekCache`) and **saves what it computed on finishing** (`storeInCache`, with
  `createResultCache`'s `put`), with the same key. Cost: N identical long queries at once
  may compute all N (each within its connection's cap); the one that arrives after
  another finished serves it from the cache. One served from the cache held a slot for an instant.
- **The one that already launched its job in the source in another call stays out of the cache**
  (`request.cache: "off"`, which the queue sets when the query already has a receipt). Serving from
  the cache would leave that job running (and charging) without an owner, and saving what it collects would
  tie it to the invalidation generation of now when the job left earlier. Consequence:
  against a source with `async_jobs` in serverless, the query looks at the cache in the call that
  launches it and **never saves** (the one that collects is another call). In server mode, which waits in the
  same process, it does save.
- **The result the queue saves for its job** is still its own (file store,
  `QUERY_JOB_RESULT_HOURS`, only whoever asked for it, with `access`); the cache is something else. The job's
  file **does not carry `expiresAt`** (until when the cache is valid is not about that result) and the
  job's view gives it as `null`: that way the file does not change shape and there is no need to raise
  `QUERY_JOB_RESULT_VERSION`.
- **Time goes in the key** (`timeoutMs`, as in this ADR). A long query runs with
  `QUERY_JOB_TIMEOUT_SECONDS` and a direct one with `QUERY_TIMEOUT_SECONDS`: **they are not shared
  with each other by default**, but two equal long queries are, and the queue and the direct path are if
  they ask for the same `limits.timeoutMs` (there is a test of the three cases). Taking `timeoutMs` out of the key
  (a cut for time is an error, never a half result) would make them always shared;
  **it was not done: the team decides it.**

### Files: the key carries what is loaded in the space

> Since ADR 0064 the fingerprint (`storeStamp`) counts only the connection's rows: a store
> session no longer sees another's tables, and loading into one does not recompute the others'.

A files connection queries the materialization store, and a store session sees
**all** the tables of the space (ADR 0040): all file connections count as a
single one for access (ADR 0032, approved extension). Reloading a table changes neither the
dataset's version, nor the connection, nor its state. That is why the key adds, only for connections that
run on the store, a fingerprint of **all the `materialization` rows of the space**
(`storeStamp`): which table, of which connection, its state, the number of its last load (`load_id`,
new on each load), when it ended, its rows and the file's fingerprint. It comes from the database, not from
a notice: it does not depend on someone remembering to invalidate or on the cache being up. The row
changes when the load starts and when it ends; what is computed in between is left under a key that is no longer
built. Removing a table also changes the fingerprint. (Since the integration review: with a
load in progress the cache is not used, and what is computed is saved only if the fingerprint is still the same on
finishing, because removing a table can build a previous fingerprint again. See below.)

- It costs: **any load or removal of a table of the space recomputes what is saved by
  all its file connections**, even if it does not touch the table a dataset queries. It is the
  prudent thing: a query can read any table of the space. Connections of a SQL source
  do not change.
- A gap we leave on record: if a process dies between the change of the table and the `ready` of its
  row, the row stays in `loading` until the load expires and another takes it, and the fingerprint does not
  change meanwhile. What was saved before starting that load is no longer delivered (the row changed on
  taking it); what was computed during the window, with the old table, may still be delivered until
  the row changes again. **(Closed in the integration review, below: with a row
  in `loading` in the space the cache is not used.)**
- It was tested end to end: load, query, query (it comes from the cache), reload with other
  data, query (the new ones come out); the same when the dataset is in one connection and the table
  was loaded by another; removing the table; and that data access still governs (whoever sees the north does not
  receive what was saved by whoever sees everything, not even after reloading).

### Migration

This branch's was `0022_cache_policy`; `main` already had `0021_query_jobs` (position 16) and
`0023_file_upload` (17). It remains in **position 18** of the journal, with a date later than 0023, with
the same SQL, and its snapshot includes all the tables (`prevId` = 0023's). **It is called
`0024_cache_policy`, not `0022`:** `drizzle-kit` takes as base the highest-numbered snapshot, and
with a `0022` placed after `0023` it generated the migration again (drift).
`MIGRATION_COUNT` goes to 19. A database with `main`'s 18 migrations applies the new one and does not
repeat it.

### New tests

They were written with the code already integrated (what is from `main` and from this branch arrived together), not
before; that is why each one was checked by **removing its defense** and seeing it fail:

- `query-cache-files.test.ts` (6): the cases above. Without the store's fingerprint, 5 fail.
- `query-jobs-cache.test.ts` (14), by the queue's two paths (source with jobs and source
  that runs whole): the second equal long query comes from the cache with a single query to the
  source; another scope does not share and the same one does; the decision is the one on running (the rule changes
  between asking and running); a draft does not touch the cache; queue and direct do not share with the usual
  caps and do with the same time; the query that already launched its job neither serves from the cache nor
  saves. Without `cache: "off"` 2 fail; with the queue outside the cache, 8.
- `query-cache.test.ts` (+3): what is from the cache is delivered with the connection full; twenty equal
  requests take a single slot (the maximum of rows in `query_slot` is 1, with cap 1 and no queue);
  waiting for a slot does not count in time. With the slot taken before the cache the first two
  fail; without discounting the wait, the third. That test's fixture was touched (from task
  10): the connection's cap and queue went to 4 and 64, so twenty requests without cache
  fit (the control "without the shared wait there would be twenty").
- `result-cache.test.ts` (+6): `put` saves, does not take the claim, does not save what is born expired,
  sends large ones to the file store, does not throw if storage fails and respects the
  validity.
- `query-cache.test.ts`: `store` enters the test of the key by parts.

### For the team

- Take `timeoutMs` out of the key, so the queue and the direct path always share? Today they do not
  share by default.
- A long query against a source with `async_jobs` in serverless reads the cache but does not save:
  the two calls are different and the result cannot be tied to the invalidation of now. If
  saving matters, the generation has to be saved in the long query's row.
- The result file of a long query does not carry `expiresAt`
  (`QUERY_JOB_RESULT_VERSION` is not raised). If carrying it is preferred, it is a version 3 with its conversion.
- Any file load in the space recomputes what is saved by all the file
  connections of the space.

## Integration review (2026-11-18)

Cold review in another session, bounded to what changed on merging this branch with `main` (the merge
and the commit of tests, migration and documents). The question: can the cache, by any of the
three paths (direct, queue, files), deliver to someone a result they must not see, or an
old one that no longer corresponds? Review PR: another change, towards `claude/f1-t10-cache`.

### What held up

- **The key on the three paths.** A single one, `planCache`, with the whole fingerprint. The queue decides on
  running (`prepareRun`, with the requester read again), so a change of rule between asking and
  running changes the key. What the queue saves is `toStored` of what `executeQuery` returned
  with that decision: already filtered. `put` uses the same key as `serve`; overwriting is replacing one
  entry with another of the same key (same fingerprint, same scope, same generation). If two
  write a large result at once, at most an entry is left whose SHA-256 does not match the
  file, and that is read as a cache miss.
- **Two spaces do not share:** the space goes in the key, `storeStamp` is of the space and the store
  session sees only that space. **Two file connections neither:** the connection and the dataset
  go in the key, and the access decision is the dataset's.
- **The connection's slot.** Only `fromSource` reaches the source, and always with a slot (its own, or
  the one the queue brings). Nobody waits for another while holding a slot: the queue neither claims nor waits;
  whoever waits on the direct path has no slot yet; whoever computes waits for their slot with the
  claim set, but nobody who holds a slot waits for them. There is no cycle. Today the queue is the
  only one that passes `slot`, and always together with `background`.
- **`cache: "off"`.** Without a plan neither `peekCache` nor `put` is called, and there is no other path to the
  cache.
- **Migration `0024_cache_policy` (position 18).** `check-migrations` green. A database with `main`'s 18
  migrations applies the new one (six columns), and running them again does nothing.

### Fixed, each thing with its test written before, which failed without the fix

1. **Files: a load that does not get marked ready let the old one be served.** `materialize`
   moves the row to `loading`, changes the table and marks it `ready` in another transaction. If that last one
   fails (the process need not die: a database or audit error is enough), the
   row stays in `loading`, the fingerprint does not change and nobody takes it up: for an hour nobody can
   reload or remove that table, and afterwards only if someone does it by hand. What was computed in that
   state with the old table kept being delivered after the change, until it expired (with the
   manual policy, 30 days). **It is not acceptable.** Now `storeStamp` gives no fingerprint while any
   row of the space is in `loading`, and `planCache` does not use the cache: it neither reads, nor claims, nor
   saves. Test: `query-cache-files.test.ts`, the row to `loading`, query, change the table
   without marking it ready and query (before the old one came out from the cache).
2. **The queue dated what it saved on finishing.** A long query (900 s by default, up to
   86,400) reads at the start, and was left as just made: with a duration it was delivered older than
   the policy allows, and with "until a time of day" a query that crossed that time
   left the previous one valid until the following day. Now `put` receives `startedAt` (the cache's
   clock before going to the source): it is valid from there, and does not save what expired while it was
   computed or what passed the life cap. Tests: three in `result-cache.test.ts` (manual
   clock) and one for each path of the queue (slow source, one-second policy: nothing is left
   saved).
3. **Defenses without test.** The two validity checks of `peekCache` (today's policy and the
   life cap) survived removed: now two tests through the queue with the cache's clock in
   hand. And that the queue does not join the shared wait was only noticed indirectly by the date
   test: now the claims are counted (the queue, none; the direct path, one).
4. **The merge deleted `meta/0018_snapshot.json`**, which is `main`'s (the same on both sides). It was
   restored; merging another change would have deleted it from `main`.
5. **Files: removing a table could revive what was computed with it.** The store's fingerprint is
   read before the data, and the key relied on a fingerprint not being built again. Reloading
   meets this (the row stays, with another `load_id`), but removing does not: the row disappears and the fingerprint
   goes back to the previous one. If a whole load falls between reading the fingerprint and reading the data, what
   is computed sees the new table and is left under the previous fingerprint; on removing that table, that fingerprint
   comes back and what was saved (the rows of the removed table) was delivered from the cache. Now the
   plan of file connections carries `keep`: on finishing the fingerprint is read again and it is
   saved only if it is the same. On the direct path it goes to `serve` (new `keep` in
   `createResultCache`: if it says no, or fails, it is delivered without saving and the claim is released);
   in the queue, `storeInCache` does not call `put`. Test, by both paths: the empty space,
   a load of `ventas` right before opening the store session, query, remove `ventas`
   and query (before it came from the cache; now it fails as without cache). And three in `platform`.

### The integration's defenses, removed one by one

Without leaving them in the repo. All make some test fail:

| Defense removed                                        | Tests that fail |
| ------------------------------------------------------ | --------------- |
| The store's fingerprint in the key                     | 6               |
| No cache with a load in progress (`planCache`)         | 1               |
| No cache with a load in progress (`storeStamp`)        | 1               |
| `cache: "off"` in `runQuery`                           | 2               |
| `cache: "off"` that the queue asks for                 | 2               |
| The slot taken after the cache                         | 2               |
| Discounting the wait for a slot                        | 1               |
| Counting the wait for whoever computes                 | 1               |
| The queue with `peekCache` and `put`, not with `serve` | 4               |
| `peekCache`: today's policy                            | 2 (before, 0)   |
| `peekCache`: the life cap                              | 2 (before, 0)   |
| `put`: the life cap                                    | 1               |
| `put`: the start date (before the fix)                 | 3 + 2           |
| `keep` on the direct path                              | 1               |
| `keep` in the queue                                    | 1               |
| `keep` that always says yes                            | 2               |
| `serve` that does not ask `keep`                       | 2               |

### Noted, not changed

- **Removing a table** is two steps: deleting the store's table and then its row. If it is cut in
  between, the row is left `ready` without a table and what was saved before keeps being delivered until it is
  removed again. It is acceptable: whoever removed receives an error, and retrying changes the fingerprint.
  Closing it requires changing the order of task 17.
- **Loading and removing the same table within a single query**: if both things end between
  the query reading the fingerprint and reading it again, and the query read the table while it
  existed, the fingerprint comes out the same and what is computed is saved. It takes a whole load and removal
  within one query; it is left on record.
- **`put` can replace a newer entry with an older one** of the same key (two
  equal long queries). What remains is valid since its computation started, so it never goes past
  its policy. It is left.
- **The direct path also dates on finishing** (`computeAndStore`), bounded by
  `QUERY_TIMEOUT_SECONDS` (60 s by default, up to 3600). It is task 10's, already reviewed: it goes to
  "For the team". **Answered on 22-Nov-2026: it dates on starting** (see "The team's decision on the
  direct path", at the end, and ADR 0109).
- **`cacheContextOf` reads the dataset's connection of today; the queue runs the one it saved on asking.** If
  the dataset moves while a long query waits, the key mixes the two. It is the race
  task 10's review already noted, now with the window of the queue and not of an instant.
  No way was found for it to reach another scope, and with secrets editing the old connection changes the
  key all the same (they are sealed again). It is left.
- **`slot` and `background` travel together only by habit.** If someone passed `slot` without
  `background`, that request would wait for another while holding a slot.

### For the team

- There is no file cache in a space while a load lasts, or while a row stays
  stuck in `loading` (until someone reloads or removes that table, after the hour).
- Should the direct path also date on starting? Today a query that crosses the time of
  "until a time of day" leaves the previous one valid until the following day, if it takes long enough.
  **Answered by the team on 22-Nov-2026: yes, it dates on starting** (see below).
- `createResultCache` adds two things to its contract: `startedAt` in `put` (mandatory) and `keep`
  in `serve` (optional).

## The team's decision on the direct path (2026-11-22)

**What is saved in the cache carries the date of when reading the source started, as `put`
already did, and not that of when it finished computing. If on coming back the result already expired according to the
policy, it is not saved: it is delivered to whoever asked for it, but does not remain in the cache.** No path
saves a result older than its policy.

What happened, with a 60-second policy: A reads the source at t0 and stops for 100 s; their claim
expires; B takes the claim, computes and saves the new one; A comes back and saves over it what they read at t0,
dated later than B's; at 156 s from t0 the cache delivered A's. The same happened without losing
any claim (A alone, stopped for the same time) and another change had not brought it: the cause was that
`computeAndStore` set `storedAt` with the clock of when it finished (a review of its own).

How it ended up, in `result-cache.ts`:

- `put` and the direct path (`serve`, also when it could not claim and each one computes
  theirs) go through a single function, `store`, with a single dating rule (`datingOf`): `storedAt`
  is the moment the computation started; what already passed its policy or the installation's life
  cap is not saved; the entry's deadline in the adapter is what is left of the policy
  from now, not from `storedAt` in full. With two functions it could not diverge again.
- Whoever computes takes the time right before calling `compute`: the reading of the source happens
  inside.
- `keep` is asked only if what was computed is still valid, and the validity is measured again after
  asking, because the question can take a while.
- The `ServedResult` of what is `computed` brings `storedAt` from the start of the computation and its `expiresAt`
  may already be in the past: it was delivered, but not saved. The caller (`serveFromCache`) does not
  use it in that case; it only reads these fields when the cache delivers it.
- The other two "it is not overwritten" of this ADR do not change: an older entry can replace a
  newer one of the same key (`put`), but it never goes past its policy.

Tests: `testing/result-cache-dating.ts`, a suite that runs against the cache in memory, in
Postgres and in Redis, with the test's clock (ADR 0042). It reproduces the four steps, A alone, the
crossing of the time, and checks that a computation that ends within its policy is saved and
served until `inicio + política`, not until `fin + política`.
