# 0041. Result cache: key, policies, shared wait and large results

Phase and task: F1 · 10

Date: 2026-11-18. Status: the builder's proposal, cold-reviewed on 2026-11-18 (see "Changes from the
review", at the end), pending the team's approval. Task 10 of F1. Anything marked as a proposal was not
requested.

The request: the query engine's cache, with its key, four policies (no cache, for a duration, until a
time of day, manual), a shared wait between instances, compression and large results in file storage. It
is done when twenty simultaneous requests produce a single query with two instances. It also has to meet
the cache rules of the data access contract (ADR 0032).

## Decision

### Where each piece lives

- **`@mixto/core`:** the policy (`cache-policy.ts`): its shape, its validation and which one applies.
- **`@mixto/query`:** when a result expires (`cache-expiry.ts`), because "until a time of day" needs the
  time zone and calendar the parser already uses.
- **`@mixto/platform`:** storage and waiting (`createResultCache`). It does not know what a result is:
  it saves a JSON value under a key the caller builds. It uses F0's cache and file adapters (ADR 0012):
  it adds no dependency and works with any adapter that passes the conformance suite.
- **`apps/web`:** the key and what is saved (`query-cache.ts`), step 5 of the engine
  (`query-run-cache.ts`) and choosing the policy (`cache-settings.ts` and its routes).

### The key (rules of ADR 0032)

The SHA-256 digest of: the space, the connection, the dataset, its version number, the query
fingerprint, the four limits it runs with, the connection's state and the invalidation generations. It
meets the contract's three rules:

1. **It carries the whole fingerprint** (`queryFingerprint`: values, context variables used and the
   requester's access decision, by scope and not by person), plus the dataset and its version. It
   removes nothing and does not build the access part on its own. It adds the following:
   - the **connection**, because `updateDataset` moves a dataset without changing its version;
   - the **connection's state** (connector, data version, non-secret data and a fingerprint of the
     sealed secrets, without opening them, which the vault provides): changing where a connection or its
     credential points changes the key, without hooking anything into `updateConnection`; the name does
     not count (secrets, since the review);
   - the **four limits**: a result cut to fewer rows is no good to someone who asks for more;
   - the invalidation **generation** (below).
2. **Only what `executeQuery` returns** under that same decision is saved: columns (with `masked`, which
   ADR 0038 requires) and already filtered rows. Never raw rows.
3. **The decision is taken on every request, before searching**: `runQuery` computes the access decision
   and the fingerprint before step 5. A change of policy or values changes the key on the next request;
   no invalidation is needed for correctness.

**What goes into the cache:** only a dataset's published version. A draft and an ad hoc query (free SQL)
run as before, after `assertFullConnectionAccess` (proposal): an editor wants to see what they wrote,
and free SQL does not go through a decision that can be shared.

### The four policies

They are chosen per dataset, with a default per connection and another per installation
(`QUERY_CACHE_DEFAULT_SECONDS`, 0 by default). The dataset's applies; if it has none, its connection's;
if neither, the installation's. **With none, there is no cache: everything works as before.**

| Policy     | Valid                                                 |
| ---------- | ----------------------------------------------------- |
| `none`     | Never: it always queries the source                   |
| `duration` | N seconds from when it was saved (1 second to a year) |
| `daily_at` | Until the next time the space's clock reads `HH:MM`   |
| `manual`   | Until someone invalidates it, with a maximum age      |

- **Today's policy decides.** Each result records when it was saved, and its validity is measured on
  read with the policy in force at that moment. Shortening it immediately expires whatever would no
  longer be valid; setting "no cache" stops serving it (proposal).
- **`daily_at` and clock changes.** A time that does not exist on a given day expires when the clock's
  jump ends, at the first time that exists afterwards (with a jump from 02:00 to 03:00, the 02:30 ones
  expire at 03:00; the team decided this on 19-Nov-2026, and the fix implemented it); a time that occurs
  twice counts on the first occurrence if it has not passed, and otherwise on the second. The time zone
  is the space's (`workspace.timezone`); nothing is hard-coded.
- **Maximum age (`QUERY_CACHE_MAX_AGE_HOURS`, 720 by default).** Nothing lives longer than this, not
  even with `manual`: what nobody invalidates does not accumulate forever (proposal).
- **Where it is saved:** plain columns `cache_policy`, `cache_seconds` and `cache_daily_at` on `dataset`
  and on `connection` (migration 0024, previously 0022; see "Integration with tasks 11 and 17"), not a
  document: they are three values the database checks with a constraint, and there is no shape to
  evolve. Empty means "inherits".
- **Changing it** leaves a `dataset.updated` or `connection.updated` entry in the audit log, with before
  and after. Routes: `GET` and `PUT /api/w/[slug]/datasets/[id]/cache` and `.../connections/[id]/cache`.
  The editor shows it in the Cache tab, with which one applies and where it comes from. Changing it
  requires `query.edit` (dataset) or `connection.manage` (connection).

### Invalidating

The cache cannot delete by prefix, so invalidating means changing a **generation**: a random value per
scope (space, connection or dataset) that goes into the key. What was saved under the old generation is
left with no key that finds it and goes away when it expires. A query already in flight when
invalidation happens saves under the old generation: nobody sees it. The generation lives for the
maximum age plus an hour, so returning to the initial value revives nothing. `invalidateQueryCache` is
the function; **its routes, audit and screen belong to task 19**.

### Shared wait between instances

A request that does not find the result claims the key with `Cache.setIfAbsent` (new in the cache
contract, with its case in the conformance suite): atomic in the database, also across instances (a
single `insert … on conflict … where vencido` statement). The winner computes; the others wait **by
watching the cache** every 40 to 250 ms, without holding a connection or opening a transaction (with a
database lock, twenty waiters would exhaust the connection pool).

- The winner **looks at the cache again** before computing: another may have finished just before.
- The claim **expires on its own** (15 s) and the computing request **renews** it, only while it is
  still theirs (ADR 0075): if its process dies, another takes over within seconds; a slow one is not
  robbed.
- If the computing request **fails**, nothing is saved (an error is not shared) and the others claim
  again: one computes and the rest keep waiting, each with their own deadline.
- Every wait has the **query's deadline** (`limits.timeoutMs`, the source's `timeout` error) and the
  requester's **signal** (cancel, 409): waiting for another counts as waiting for the source, and
  someone who leaves does not cut off the one computing. If a waiter takes over, it goes to the source
  with what remains of that deadline, not with a fresh one: no request exceeds its limit (since the
  review).
- Each request **authorizes and records its own execution** (`from_cache` and without `bytes_read`) and
  checks the schema (ADR 0038) against the saved columns: the cache does not hide a change in the
  source.
- **Nothing in storage makes a query fail.** If reading, saving or claiming fails, it is logged and
  things carry on as if there were no cache.

### Compression and large results

The result is saved as gzip-compressed JSON (`node:zlib`, no dependencies). Up to
`QUERY_CACHE_INLINE_MAX_KB` (256 by default, after compression) it goes into the cache entry, in base64;
above that it goes to file storage (`qres/<espacio>/<huella>.json.gz`) and only the reference stays in
the cache, with its size and SHA-256. The file is written first and the entry after: an entry always
points to something that exists. A missing or altered file, or one that does not decompress, **is a
cache miss, not data**: it is computed again. The hourly cleanup deletes files whose entry no longer
exists (`pruneResultFiles`).

## Proposals (not requested)

- Only the published version goes into the cache.
- Today's policy decides the validity of what is already saved.
- A maximum age with `QUERY_CACHE_MAX_AGE_HOURS` (720 hours) and `QUERY_CACHE_INLINE_MAX_KB` (256).
- Invalidating by a generation in the key, not by deletion.
- An improvement to the cache contract: `setIfAbsent` (and, since ADR 0075, `renewIfOwner` and
  `releaseIfOwner`).
- The installation default as a number of seconds (`QUERY_CACHE_DEFAULT_SECONDS`), not a whole policy.
- The response adds `expiresAt` (when what was saved expires) and the editor shows it.

## What it does not cover

- **Manual invalidation** (routes, audit, screen) and **prewarming**: task 19. Today a manual policy is
  renewed by changing the version or the connection, or with `invalidateQueryCache`.
- **Serving expired data while it refreshes** (the plan's "serve and refresh"): not included. It needs a
  refresh policy, which task 19 or F4 will decide.
- **The UI for a connection's default policy:** the route exists; the connections screen does not show
  it yet.
- **A query with `{{now}}` barely benefits:** `now` goes into the fingerprint with second precision and
  changes the key.
- **If the computing request fails, the others take turns** computing and failing. Each has its own
  deadline, but a source that is slow to fail makes those behind wait. The error is not saved.
- **With `CACHE_DRIVER=memory` the wait is per instance**, because that cache belongs to the process.
  The configuration already prevents using it with several instances.
- **A saved result can lose its file in a window of milliseconds** if the cleanup runs right between
  writing the file and the entry: it is computed again.

## For the review

The key gets a reinforced review (a badly built key shows one person's data to another). What to check:
that `queryFingerprint` goes in whole (`query-cache.ts`, `queryCacheDigest`); that the access decision
is taken before `planCache` (`runQuery`); that there is no other path to the cache that bypasses
`runQuery`; and that what is saved is `toStored(result)` and nothing else.

## How it is tested

- `packages/core/src/cache-policy.test.ts`: shape, validation, columns and which one applies.
- `packages/query/src/cache-expiry.test.ts`: the four policies, the time of day in five time zones and
  clock changes (spring forward and fall back, in America and Europe). Since a later change, also the
  edges of the forward jump, a half-hour one (Lord Howe) and a whole day that did not exist (Apia,
  2011).
- `packages/platform`: `setIfAbsent` in the conformance suite (also twenty claims at once, a single
  winner, against Postgres) and `result-cache.test.ts` (29 after the review): compression, large ones to
  files (disk and an S3 service if `TEST_S3_*` is set), a damaged file, validity, maximum age, twenty
  requests across two caches, failure of the computing request, an orphaned claim, deadline,
  cancellation, storage failures and file cleanup.
- `apps/web/src/server/query-cache.test.ts`, with the real database, two instances (two connection
  pools, two caches) and a fake source that counts queries:
  - **The condition:** twenty simultaneous requests from two instances produce a single query to the
    source and all twenty get the same result; the control with "no cache" gives twenty.
  - **The four policies**, inheritance dataset → connection → installation, and shortening the policy.
  - **ADR 0032 rules:** a different scope does not share (four people, four scopes); two with the same
    scope do; the wildcard is not the complete list; a change of value, region or column class shows on
    the next request; what is saved is already filtered; without an access policy people share and the
    fingerprint does not change; free SQL still requires full access.
  - The new version, going back to an earlier one, moving the dataset, changing the connection, the
    limits, the parameters, large ones to files, the cache down and a waiter that stops waiting.
- `apps/web/src/server/cache-settings.test.ts`, `lib/dataset-client.test.ts` and
  `components/datasets/datasets-ui.test.tsx`: choosing the policy, its permissions and its audit.
- `packages/db/src/schema.test.ts`: the constraint on the three columns.

## Changes from the review

Cold review in another session (2026-11-18), with the plan's reviewer model; the key got the reinforced
review this ADR asked for. **The key held up:** no way was found for two people with different scopes,
or the same one before and after a rule change, to share an entry. Checked: the fingerprint goes in
whole, with the access decision taken in the same request; the key is built with `JSON.stringify` of
fixed fields (no collisions from how it is written); a non-finite number parameter never reaches the
fingerprint (the parser rejects it); the version number is not reused (a version is never changed or
deleted on its own, the database prevents it, and it goes only with its dataset, whose identifier does
not come back); nothing outside `runQuery` reads the cache or the `qres/` files. The condition is truly
demonstrated (below, the defenses removed one at a time).

What changed, each thing with its test written before, which failed without the fix:

1. **The connection's credential goes into the key.** The connection's state did not change if only a
   secret was changed: with the manual policy, what the previous account had answered was still
   delivered until the maximum age (30 days), and manual invalidation does not exist until task 19.
   Today it is almost harmless (in Postgres the user, which does count, is readable data), but in a
   warehouse with a service account (task 15, already in main) or an API with a token the credential
   decides what is visible. Now a fingerprint (SHA-256) of the secrets as sealed goes in, without
   opening them. The vault computes it (`sealedSecretsStamp` in `connection-vault.ts`), which is still
   the only module that reads that table (`connection-boundary.test.ts` requires it, and the first
   version of this fix broke it), and `runQuery` passes it in, since it already uses it to open the
   connection; it is only requested if the policy saves something. Since sealing carries a random
   number, writing the same password again, or rotating the master key, also changes the key: the result
   is recomputed once, which is the safe side. It changes a decision of the builder ("the state ignores
   secrets"). Test: changing the password with `updateConnection` no longer serves what was saved
   (before, it did).
2. **Waiting for another request counts toward the query's time.** A request that waited and then took
   over (because the computing one failed or left) got its full time again: a request could last twice
   `QUERY_TIMEOUT_SECONDS`, and in serverless mode that can exceed the function's time limit. Now it
   goes to the source with what it has left; `withinTime` accepts what was already spent and the error
   still states the full limit. Test with two instances: the computing request leaves at 800 ms and the
   other, with a 1500 ms limit, answered at 1975 ms; now it is cut off on time.
3. **Each key reads only its own file.** The entry followed the file reference it carried. The app only
   writes the one for its key, so it was not an open path, but an entry pointing at another space's
   file, with its size and fingerprint, would have been delivered. Now it has to be the file of its key,
   or it is a cache miss.
4. **Tests for defenses nothing covered** (they passed, but removing the defense made nothing fail): an
   altered file of the same length that decompresses fine (only the SHA-256 stops it), the claim placed
   by `serve` expiring on its own if the computing request stops renewing it (the previous test planted
   the claim by hand), the claim winner looking again before computing (built without depending on the
   clock) and lowering the maximum age expiring what was already saved.
5. **The clock jump was described the way the code does not do it.** This ADR and the comment said a
   nonexistent time "is valid from when the jump ends" (03:00); the code and its test shifted it by the
   length of the jump (03:30). The review fixed the text, not the computation, and left it to the team.
   The team chose 03:00 on 19-Nov-2026 (decision 4 of another change), and the fix changed the
   computation and its test: now it expires when the jump ends, as the original text said.

**The defenses removed one at a time**, none kept in the repo: 34 changes to the code (31 single and 3
in pairs), running the cache tests of `platform`, `query` and the app. 28 make some test fail. The
condition falls with each of its own: if the claim always wins, if `setIfAbsent` overwrites a live claim
in Postgres or if the computing request does not release it, the test of twenty requests across two
instances fails. The parts of the key fail too (fingerprint, access decision, limits, connection state
and its secrets, version, generations), as do the claim's expiry and renewal, the second look, the
deadline and the waiter's signal, the SHA-256, today's policy, the maximum age, what is born expired,
leaving drafts out, `from_cache` without bytes read and discounting the time waited (the secrets one was
repeated after moving its reading to the vault: without the fingerprint, the credential change test
fails). The 6 that survive are double layers: the two checks of the signal (each survives alone, they
fail together), pinning the file to its key and reading `names.file` (the same), the file length and the
decompressed size (the SHA-256 and the gzip check cover them) and the waiter looking at the cache again
(the claim and the second look cover it). The connection and the space in the key are only detected by
the key-by-parts test: the connection's state covers them, since its sealed secrets are unique, as does
the dataset, whose identifier is not repeated across spaces.

What the review leaves noted and did not change:

- **File store down.** If saving a large result fails, the computing request delivers its own and
  releases the claim without leaving an entry; those waiting take turns computing one by one (slower
  than without a cache, and with a slow source some run out of time). It was not changed to saving it in
  the cache, which would put results of up to `QUERY_MAX_RESULT_MB` into `cache_entry`.
- **The claim does not check who owns it** (fixed; no longer accepted). Renewing wrote over it and
  releasing deleted it without comparing: if the computing request's claim expired and another took it,
  the first one deleted the second's claim when it finished. [ADR
0075](0075-the-cache-claim-has-an-owner.md) (decision 5 of the team in another change) adds
  `renewIfOwner` and `releaseIfOwner`, atomic, to the contract, and the result cache only renews and
  releases if the claim is still its own.
- **An entry the app cannot read** (`fromStored` returns `null`, for example one written by another
  version) is ignored but not replaced: until it expires, that key goes to the source without
  coordination.
- **With `CACHE_DRIVER=memory` the invalidation generation can be evicted by the cap of 10,000 entries**
  before a result saved after invalidating; that result would be seen again. It only changes how fresh
  the delivered data is, never who gets it.
- **The manual policy answers `expiresAt: null`** ("it does not expire by time"), although the maximum
  age does expire it; and a duration longer than the cap answers with the duration's date. That is what
  this ADR proposes; real validity is governed by the cap.
- **The key's connection comes from `resolve` and its state from another read**: if the dataset is moved
  right between the two, that key mixes the two connections. Only that race produces it, and what gets
  computed comes from `resolve`'s connection anyway.
- **The connection's state is read before opening it.** If someone changes the connection while a
  request is in flight, what the new connection returns is saved under the key of the previous state.
  With secrets it is not seen again: every time the connection is saved they are sealed again (random
  number) and the key never repeats. Without any secret, going back exactly to the previous data before
  the entry expires would serve it. This already happened before the review (more so, because secrets
  did not count); it is noted, not changed.

### For task 11 (long query queue), on merging with this one

(Resolved: see "Integration with tasks 11 and 17", below.)

Another change also rewrites the block of `runQuery` this task touches. What it has to respect:

- **Its `stored` target does not say whether it is the published version.** As is, it falls into the
  free SQL branch: it requires full access (ADR 0032) and never goes into the cache. It has to carry
  whether it is the published one, take the access decision when running (with the actor read again) and
  use the same key, with `planCache`.
- **The connection slot goes inside `fromSource`**, after the cache: only the computing request takes
  it. If it is taken earlier, twenty identical requests occupy twenty slots, and with a slot supplied by
  the caller (`request.slot`) a request waiting for another may be holding the slot the other needs to
  compute.
- **`QuerySuspended` inside the computation releases the claim** as if it had failed: the waiters would
  start another identical query. A suspended query should not go through the shared wait, or should save
  its result under the same key when it finishes.
- **A long query's time is different**, and `timeoutMs` goes into the key: what the queue computes is
  not shared with what is requested inline. That is safe; if sharing is wanted, `timeoutMs` can be taken
  out of the key (a time cutoff is an error, never a partial result), but that decision belongs to
  task 11.
- **The result the queue saves for its job** (outside this cache) belongs to the requester's access key:
  only that person collects it, or whoever goes through the same decision. If it is also saved in this
  cache, it must be with `planCache`, never with a separately built key.
- **The discount for time waited** (point 2) uses `fromSource(since)`; the new block has to keep it.

### For the team

- Point 1 changes a decision of the builder: the credential now counts in the key.
- The clock jump: does it expire at 03:00 (when the jump ends) or at 03:30? Answered: the team chose
  03:00 on 19-Nov-2026 (decision 4 of another change), and the fix implemented it. The repeated hour in
  autumn stayed as it was.
- What the builder left to the team still stands: `setIfAbsent` in the cache contract, "manual" without
  user-facing invalidation until task 19 (switching to "no cache" and back serves the same entry), and
  the unrequested proposals.

## Integration with tasks 11 and 17 (2026-11-18)

Since this branch was built, the long query queue (task 11, another change, ADR 0034) and files on the
materialization store (task 17, another change, ADR 0040) went into `main`. All three touch query
execution. Merging them left **a single cache and a single key** (`planCache` and `queryCacheDigest`),
whatever the path. The tests of all three tasks still pass; below, what was decided and what is new.

### The connection's slot, inside `fromSource`

The engine takes the connection slot (ADR 0034) **inside `fromSource`, after checking the cache**: only
the computing request takes it. A cached result takes no slot, and twenty identical requests take one,
not twenty (it is still the last thing before opening the session). Time spent waiting for a slot **does
not count** toward the query's time, as ADR 0034 requires; time spent waiting for another request
computing the same thing **does count** (this task's review). The two discounts are added up in
`fromSource(since)`. With `request.slot` (a slot the caller already holds, the queue) no other is taken.
Since the slot is taken after waiting for the computing request, a waiter's deadline now includes the
time the computing request waited for its slot.

### The queue: it reads the cache on running and saves on finishing, with the same key

Decision, in line with what ADR 0034 ("the cache is checked inside `runQuery` as usual, at run time")
and 0041 ("take the access decision when running and use the same key, with `planCache`") say: **the
queue uses the cache**, and does so through `runQuery`, the only path that runs queries.

- The saved query now says whether it is the published version (`StoredTarget.dataset.source`, ADR 0034,
  "Integration with the access contract"), so it goes in with its dataset and version. The access
  decision is taken at run time, with the requester read again (`prepareRun`), and goes into the key
  through the fingerprint, just as on the direct path. A draft or ad hoc query through the queue does
  not go in, as on the direct path.
- **It does not join the shared wait.** The queue reaches `runQuery` with its slot already taken
  (`request.slot`): waiting for another computation while occupying a slot could mean holding the slot
  the other needs. Also, a query on a source with `async_jobs` spans calls and would release the claim
  when suspended (`QuerySuspended`). So the queue **checks the cache before going to the source**
  (`peekCache`) and **saves what it computed when it finishes** (`storeInCache`, with
  `createResultCache`'s `put`), under the same key. Cost: N identical long queries at once may all
  compute (each within its connection's cap); one that arrives after another finished gets it from the
  cache. A query served from the cache held a slot for an instant.
- **One that already launched its job at the source in an earlier call stays out of the cache**
  (`request.cache: "off"`, which the queue sets when the query already has a receipt). Serving it from
  the cache would leave that job running (and billing) ownerless, and saving what it collects would tie
  it to the current invalidation generation when the job started earlier. Consequence: against a source
  with `async_jobs` in serverless, the query checks the cache on the launching call and **never saves**
  (collection happens in another call). In server mode, which waits in the same process, it does save.
- **The result the queue saves for its job** is still its own (file store, `QUERY_JOB_RESULT_HOURS`,
  only the requester, with `access`); the cache is something else. The job's file **does not carry
  `expiresAt`** (how long the cache is valid is not a property of that result) and the job view returns
  it as `null`: that way the file does not change shape and there is no need to raise
  `QUERY_JOB_RESULT_VERSION`.
- **Time goes into the key** (`timeoutMs`, as in this ADR). A long query runs with
  `QUERY_JOB_TIMEOUT_SECONDS` and a direct one with `QUERY_TIMEOUT_SECONDS`: **they do not share by
  default**, but two identical long ones do, and the queue and the direct path do if they ask for the
  same `limits.timeoutMs` (there is a test for all three cases). Taking `timeoutMs` out of the key (a
  time cutoff is an error, never a partial result) would make them always share; **this was not done:
  the team decides.**

### Files: the key carries what is loaded in the space

> Since ADR 0064 the fingerprint (`storeStamp`) only counts the connection's rows: a store session no
> longer sees another's tables, and loading into one does not recompute the others'.

A files connection queries the materialization store, and a store session sees **all** the space's
tables (ADR 0040): all files connections count as a single one for access (ADR 0032, approved
extension). Reloading a table changes neither the dataset's version, nor the connection, nor its state.
So the key adds, only for connections that run on the store, a fingerprint of **all the space's
`materialization` rows** (`storeStamp`): which table, of which connection, its status, the number of its
last load (`load_id`, new on each load), when it finished, its rows and the file's fingerprint. It comes
from the database, not from a notification: it does not depend on someone remembering to invalidate or
on the cache being up. The row changes when a load starts and when it finishes; what is computed in
between is saved under a key that is never built again. Removing a table also changes the fingerprint.
(Since the integration review: with a load in progress the cache is not used, and what is computed is
only saved if the fingerprint is still the same when it finishes, because removing a table can rebuild
an earlier fingerprint. See below.)

- The cost: **any load or removal of a table in the space recomputes what all its files connections have
  saved**, even if it does not touch the table a dataset queries. This is the prudent choice: a query
  can read any table in the space. Connections to a SQL source are unaffected.
- A gap left on record: if a process dies between the table change and its row becoming `ready`, the row
  stays in `loading` until the load expires and another takes it over, and the fingerprint does not
  change meanwhile. What was saved before that load started is no longer delivered (the row changed when
  it was taken); what was computed during the window, with the old table, may still be delivered until
  the row changes again. **(Closed in the integration review, below: with a row in `loading` in the
  space the cache is not used.)**
- Tested end to end: load, query, query (served from the cache), reload with different data, query (the
  new data comes out); the same when the dataset is in one connection and the table was loaded by
  another; removing the table; and that data access still applies (someone who sees the north does not
  receive what someone who sees everything saved, not even after reloading).

### Migration

This branch's was `0022_cache_policy`; `main` already had `0021_query_jobs` (position 16) and
`0023_file_upload` (17). It ends up in **position 18** of the journal, with a date later than 0023, with
the same SQL, and its snapshot includes all the tables (`prevId` = 0023's). **It is named
`0024_cache_policy`, not `0022`:** `drizzle-kit` takes the highest-numbered snapshot as its base, and
with a `0022` placed after `0023` it generated the migration again (drift). `MIGRATION_COUNT`
becomes 19. A database with `main`'s 18 migrations applies the new one and does not repeat it.

### New tests

They were written with the code already integrated (what came from `main` and from this branch arrived
together), not before; so each was checked by **removing its defense** and watching it fail:

- `query-cache-files.test.ts` (6): the cases above. Without the store's fingerprint, 5 fail.
- `query-jobs-cache.test.ts` (14), along both queue paths (a job-launching source and one that runs in
  full): the second identical long query comes from the cache with a single query to the source; a
  different scope does not share and the same one does; the decision is the one at run time (the rule
  changes between submitting and running); a draft does not touch the cache; queue and direct do not
  share with the usual caps and do with the same time; a query that already launched its job neither
  serves from the cache nor saves. Without `cache: "off"` 2 fail; with the queue outside the cache, 8.
- `query-cache.test.ts` (+3): cached results are delivered with the connection full; twenty identical
  requests take a single slot (the maximum number of rows in `query_slot` is 1, with cap 1 and no
  queue); waiting for a slot does not count toward time. With the slot taken before the cache the first
  two fail; without discounting the wait, the third. That test's fixture (from task 10) was touched: the
  connection's cap and queue were raised to 4 and 64, so that twenty uncached requests fit (the control
  "without the shared wait there would be twenty").
- `result-cache.test.ts` (+6): `put` saves, does not take the claim, does not save what is born expired,
  sends large ones to the file store, does not throw if storage fails and respects validity.
- `query-cache.test.ts`: `store` is added to the key-by-parts test.

### For the team

- Take `timeoutMs` out of the key, so that the queue and the direct path always share? Today they do not
  share by default.
- A long query against a source with `async_jobs` in serverless reads the cache but does not save: the
  two calls are separate and the result cannot be tied to the current invalidation generation. If saving
  matters, the generation has to be stored in the long query's row.
- A long query's result file does not carry `expiresAt` (`QUERY_JOB_RESULT_VERSION` is not raised). If
  it should, that is a version 3 with its conversion.
- Any file load in the space recomputes what all the space's files connections have saved.

## Integration review (2026-11-18)

Cold review in another session, limited to what changed when this branch was merged with `main` (the
merge and the commit with tests, migration and documents). The question: can the cache, through any of
the three paths (direct, queue, files), deliver someone a result they must not see, or a stale one that
no longer applies? Review PR: another change, into `claude/f1-t10-cache`.

### What held up

- **The key on all three paths.** A single one, `planCache`, with the whole fingerprint. The queue
  decides at run time (`prepareRun`, with the requester read again), so a rule change between submitting
  and running changes the key. What the queue saves is `toStored` of what `executeQuery` returned under
  that decision: already filtered. `put` uses the same key as `serve`; overwriting means replacing one
  entry with another under the same key (same fingerprint, scope and generation). If two write a large
  result at once, at worst an entry is left whose SHA-256 does not match the file, and that reads as a
  cache miss.
- **Two spaces do not share:** the space goes into the key, `storeStamp` is the space's and the store
  session only sees that space. **Nor do two files connections:** the connection and the dataset go into
  the key, and the access decision is the dataset's.
- **The connection slot.** Only `fromSource` reaches the source, and always with a slot (its own or the
  queue's). Nobody waits for another while holding a slot: the queue neither claims nor waits; a waiter
  on the direct path has no slot yet; the computing request waits for its slot with the claim in place,
  but nobody holding a slot waits for it. There is no cycle. Today the queue is the only one that passes
  `slot`, and always together with `background`.
- **`cache: "off"`.** Without a plan neither `peekCache` nor `put` is called, and there is no other path
  to the cache.
- **Migration `0024_cache_policy` (position 18).** `check-migrations` green. A database with `main`'s 18
  migrations applies the new one (six columns), and running them again does nothing.

### Fixed, each thing with its test written before, which failed without the fix

1. **Files: a load that never got marked ready left the old data being served.** `materialize` moves the
   row to `loading`, changes the table and marks it `ready` in another transaction. If that last one
   fails (the process need not die: a database or audit error is enough), the row stays in `loading`,
   the fingerprint does not change and nobody takes the load over: for an hour nobody can reload or
   remove that table, and after that only if someone does it by hand. What had been computed in that
   state with the old table was still delivered after the change, until it expired (30 days with the
   manual policy). **This is not acceptable.** Now `storeStamp` returns no fingerprint while any row of
   the space is in `loading`, and `planCache` does not use the cache: it neither reads, claims nor
   saves. Test: `query-cache-files.test.ts`, the row in `loading`, query, change the table without
   marking it ready and query (before, the old data came out of the cache).
2. **The queue dated what it saved when it finished.** A long query (900 s by default, up to 86,400)
   reads at the start, and was recorded as fresh: with a duration it was delivered older than the policy
   allows, and with "until a time of day" a query that crossed that time left the old one valid until
   the next day. Now `put` receives `startedAt` (the cache's clock before going to the source): validity
   runs from there, and what expired while being computed or passed the maximum age is not saved. Tests:
   three in `result-cache.test.ts` (manual clock) and one for each queue path (slow source, one-second
   policy: nothing is left saved).
3. **Defenses without a test.** The two validity checks in `peekCache` (today's policy and the maximum
   age) survived removal: now two tests through the queue control the cache's clock. And that the queue
   does not join the shared wait was only noticed indirectly by the date test: now claims are counted
   (none from the queue; one from the direct path).
4. **The merge deleted `meta/0018_snapshot.json`**, which belongs to `main` (the same on both sides). It
   was restored; merging another change would have deleted it from `main`.
5. **Files: removing a table could revive what had been computed with it.** The store's fingerprint is
   read before the data, and the key relied on a fingerprint never being built again. Reloading meets
   this (the row remains, with another `load_id`), but removing does not: the row disappears and the
   fingerprint reverts to the earlier one. If a whole load happens between reading the fingerprint and
   reading the data, what is computed sees the new table and is saved under the earlier fingerprint;
   removing that table brings that fingerprint back, and what was saved (the rows of the removed table)
   was delivered from the cache. Now the plan for files connections carries `keep`: on finishing, the
   fingerprint is read again and the result is saved only if it is the same. On the direct path this
   goes to `serve` (a new `keep` in `createResultCache`: if it says no, or fails, the result is
   delivered without saving and the claim is released); in the queue, `storeInCache` does not call
   `put`. Test, on both paths: an empty space, a load of `ventas` right before opening the store
   session, query, remove `ventas` and query (before, it came from the cache; now it fails as without a
   cache). And three in `platform`.

### The integration's defenses, removed one at a time

None kept in the repo. All make some test fail:

| Defense removed                                        | Tests that fail |
| ------------------------------------------------------ | --------------- |
| The store's fingerprint in the key                     | 6               |
| No cache with a load in progress (`planCache`)         | 1               |
| No cache with a load in progress (`storeStamp`)        | 1               |
| `cache: "off"` in `runQuery`                           | 2               |
| `cache: "off"` requested by the queue                  | 2               |
| The slot taken after the cache                         | 2               |
| Discounting the wait for a slot                        | 1               |
| Counting the wait for the computing request            | 1               |
| The queue with `peekCache` and `put`, not with `serve` | 4               |
| `peekCache`: today's policy                            | 2 (before, 0)   |
| `peekCache`: the maximum age                           | 2 (before, 0)   |
| `put`: the maximum age                                 | 1               |
| `put`: the start date (before the fix)                 | 3 + 2           |
| `keep` on the direct path                              | 1               |
| `keep` in the queue                                    | 1               |
| `keep` that always says yes                            | 2               |
| `serve` that does not ask `keep`                       | 2               |

### Noted, not changed

- **Removing a table** takes two steps: dropping the store's table and then its row. If it is cut off in
  between, the row stays `ready` without a table and what was saved before is still delivered until it
  is removed again. This is acceptable: whoever removed it gets an error, and retrying changes the
  fingerprint. Closing it requires changing task 17's order.
- **Loading and removing the same table within a single query**: if both finish between the query
  reading the fingerprint and reading it again, and the query read the table while it existed, the
  fingerprint comes out the same and the result is saved. It takes a whole load and removal within one
  query; it is left on record.
- **`put` can replace a newer entry with an older one** under the same key (two identical long queries).
  What remains is valid from when its computation started, so it never outlives its policy. Left as is.
- **The direct path also dates on finishing** (`computeAndStore`), bounded by `QUERY_TIMEOUT_SECONDS`
  (60 s by default, up to 3600). It belongs to task 10, already reviewed: it goes to "For the team".
  **Answered on 22-Nov-2026: it dates on starting** (see "The team's decision on the direct path", at
  the end, and ADR 0109).
- **`cacheContextOf` reads the dataset's current connection; the queue runs the one it saved on
  submission.** If the dataset is moved while a long query is waiting, the key mixes the two. It is the
  race task 10's review already noted, now with the queue's window instead of an instant. No way was
  found for it to reach another scope, and with secrets, editing the old connection changes the key
  anyway (they are sealed again). Left as is.
- **`slot` and `background` travel together only by convention.** If someone passed `slot` without
  `background`, that request would wait for another while holding a slot.

### For the team

- There is no file caching in a space while a load lasts, or while a row stays stuck in `loading` (until
  someone reloads or removes that table, after the hour).
- Should the direct path also date on starting? Today a query that crosses the time of "until a time of
  day" leaves the old one valid until the next day, if it takes long enough. **Answered by the team on
  22-Nov-2026: yes, it dates on starting** (see below).
- `createResultCache` adds two things to its contract: `startedAt` in `put` (mandatory) and `keep` in
  `serve` (optional).

## The team's decision on the direct path (2026-11-22)

**What is saved in the cache carries the date at which reading the source started, as `put` already did,
not the date at which computing finished. If on returning the result has already expired under the
policy, it is not saved: it is delivered to whoever asked, but does not stay in the cache.** No path
saves a result older than its policy.

What happened, with a 60-second policy: A reads the source at t0 and stalls for 100 s; its claim
expires; B takes the claim, computes and saves the new result; A comes back and saves over it what it
read at t0, dated later than B's; 156 s after t0 the cache delivered A's. The same happened without
losing any claim (A alone, stalled for the same time), and no other change had introduced it: the cause
was that `computeAndStore` set `storedAt` from the clock at the time it finished (found by its own
review).

How it ended up, in `result-cache.ts`:

- `put` and the direct path (`serve`, also when it could not claim and each request computes its own) go
  through a single function, `store`, with a single dating rule (`datingOf`): `storedAt` is the moment
  the computation started; what has already passed its policy or the installation's maximum age is not
  saved; the entry's deadline in the adapter is what remains of the policy from now, not the full span
  from `storedAt`. With two functions it could diverge again.
- The computing request takes the time right before calling `compute`: the source is read inside it.
- `keep` is only asked if what was computed is still valid, and validity is measured again after asking,
  because the question can take a while.
- The `ServedResult` of something `computed` carries `storedAt` from the start of the computation, and
  its `expiresAt` may already be in the past: it was delivered, but not saved. The caller
  (`serveFromCache`) does not use it in that case; it only reads these fields when the cache is
  delivering.
- The other "it is not overwritten" of this ADR does not change: an older entry can replace a newer one
  under the same key (`put`), but it never outlives its policy.

Tests: `testing/result-cache-dating.ts`, a suite that runs against the in-memory, Postgres and Redis
caches, with the test's clock (ADR 0042). It reproduces the four steps, A alone and crossing the time of
day, and checks that a computation finishing within its policy is saved and served until
`inicio + política`, not until `fin + política`.
