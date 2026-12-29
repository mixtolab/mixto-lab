# 0083. Whoever computes does not wait for renewals that do not respond

Date: 2026-11-20. Status: accepted, reviewed (see "Changes from the review", at the end). Another pending item,
point 10 (serious, from before: it was already so in main). It touches `packages/platform/src/result-cache/result-cache.ts`, which is not a sensitive route. It carries
a review of its own at the issue's request.

## What was happening

The result cache (ADR 0041, 0075) renews the claim of whoever computes with a heartbeat, and on
finishing, `leader` did `await Promise.all(renewing)` before releasing: it waited for the renewals
in course so that one arriving late would not see the claim free and take it back, with nobody
computing. If a renewal **never responds** (the cache stopped answering that operation), that
wait does not end: `serve` does not return, with the result already computed, and whoever asked for it waits
forever. The wait depended on someone else's operation finishing, which is what the repo's rule
does not allow.

**Reproduced** with a test cache whose `renewIfOwner` returns a promise that does not resolve,
against main's code: `serve` does not return (the test cuts it at 3 s, the test's deadline, not the
code's). The four new tests fail with main's code, all by hanging.

## Decision

Whoever computes **does not wait** for their renewals. On finishing they close the heartbeat (`closed`) and release with
`releaseIfOwner`. What the wait protected is now done by the renewal itself, without deadlines:

- Before **each** step (taking back with `setIfAbsent`, the second look with `renewIfOwner`) it looks at
  `closed`. A renewal that arrives after the closing takes nothing back and notes nothing.
- If a step was already in flight when it was closed and returns the claim to it (it took it back or renewed it),
  **it releases it itself** with `releaseIfOwner(flight, owner)`: only if it is still its own, never
  another's. All the claim's operations compare the owner in a single step (ADR 0075), so
  there cannot be two owners.
- A step that **fails** after the closing could have reached the cache and taken the claim back without
  anyone knowing: it also releases, with the owner. It is not noted as a renewal failure (the
  request already ended); the failure of that release is (`result_cache.release_failed`).

## What it assumes, and what happens if it fails

- **The renewal that reached the cache and whose response never comes back** cannot release what it
  took. It is the case the fix does not close at once (an error that comes back does close): the claim stays set in the name of
  whoever already finished, with nobody renewing it, and **expires by itself in `leaseMs`** (15 s by default). It does not
  stay forever and there are no two owners. Whoever arrives in that while waits for it to expire or to
  find what whoever computed left (the usual), and then claims. The worst is a wait of
  up to `leaseMs` for someone who finds no saved result (when `keep` said no, for
  example); a datum is never lost or corrupted. A test fixes it.
- _(Changed in the review: now each operation has a deadline. See "Changes from the review", 1.)_
  **Everything else in the path is still awaited** before delivering: the `get` of the first look,
  the claim, the result's `cache.set`, the file store and the final release. If the whole cache
  stops responding (the most likely cause of a hanging renewal), `serve` hangs
  the same on those steps. Assumption: **every operation of the main path finishes or fails**. The
  adapter has to give that, and today Postgres's does not ensure it. What was checked in the repo:
  `createDatabase` opens the pool only with `max` (`packages/db/src/client.ts`) and the app calls it without
  more options (`apps/web/src/server/db.ts`); there is no `statement_timeout`, `query_timeout`,
  `connectionTimeoutMillis` or `keepAlive` on the app's pool. The only deadline that can cut
  an operation is the one whoever administers the database puts on the server (migrations respect
  it, ADR 0054). Without it, an operation that never responds (network cut without warning) leaves its
  pool connection taken until the operating system cuts the socket, and with the pool full
  the others wait for a connection without a deadline. Putting a deadline on the pool is a decision that reaches
  the whole app and **was not taken here**: it remains as an issue.
- _(Changed in the review: now they have a cap. See "Changes from the review", 2.)_
  **Each heartbeat still launches a renewal** even if the previous one has not come back (ADR 0075: one
  that does not finish cannot hold back the following ones). With the cache not responding, they pile up until
  the computation ends; with the pool without a deadline, each takes a connection. Bounding them also goes
  to the issue.

## For the tasks that follow

- **Task 29 (Redis).** The adapter's client has to put its own deadline on each operation
  (`commandTimeout` or equivalent): `serve` cannot go on waiting for a cache that does not
  answer, and Redis's hanging renewal also holds its connection. The test "una renovación
  que nunca responde" runs with the test cache; add an equal one with the Redis client
  stopped.
- Whoever launches background work tied to a request (a heartbeat, a renewal) closes it with a
  flag and makes what is left in flight undo what it wins; does not wait for it.

## Changes from the review

A review of its own (Fable 5.2, high effort, 2026-11-20), against Postgres 16. The fix
of point 10 held up. Three serious findings came out, all three of the same class as point 10
(a wait that hangs) and all three from before this PR, which left them noted in "What remains
open". Two were fixed with their tests in another change, toward `claude/arreglo-269`. The
third remains open with its reproduction and a proposal, because its cause is not in this piece.

### What held up

- **The fix of point 10.** With main's `result-cache.ts` the five new tests fail,
  all by hanging and cut by the test's deadline (this ADR and the PR said four; there are
  five since that of the failing step was added). Ten changes to the fix, one at a time and without leaving them
  in the repo: seven make some test fail (not looking at the closing before taking back, not releasing the
  take-back that wins once closed, releasing without an owner, not releasing when the step fails, removing the final
  release, never closing, noting a failure after closing). The three that survive are in
  the minor ones.
- **Neither two owners nor a lost claim.** The compensating release goes with the owner of that attempt,
  which is not repeated: it cannot release another's claim. The five tests, with their forced
  orders, also pass with the in-memory cache (run that way for the review; in the repo they use
  Postgres).
- **The tests of points 1 to 5.** Twelve changes to `postgres.ts` and `memory.ts` (not comparing the
  owner on renewing or releasing, moving the expiry's edge toward each side, treating the claim
  without a deadline as expired, not putting a deadline on it when renewing): all twelve fail. The test of point 4 fails
  if renewing or releasing stop comparing the owner.
- **No test was loosened.** The one that waited for the renewals was replaced by the one that asserts the
  opposite, which is what changed.

### 1. Serious, fixed: `serve` still hung with any other operation that did not respond

The PR removed one wait without a deadline and left the others. With a test cache that never responds
on `get`, on `setIfAbsent`, on `set` or on the final release, `serve` did not return; the same if
the file store or `keep` did not respond, and `read`, `put` and `evict` likewise. Whoever waited for another
did not respect their deadline either if the look at the cache did not respond. And before getting to `serve`, the
app reads the generations directly from the cache (`readEpochs`), also without a deadline.

**Fix: a deadline per operation, on the side of whoever waits.** A clock of this process
(`withDeadline`, `packages/platform/src/cache/deadline.ts`): it does not depend on the operation or
anyone else responding. Past the deadline, the operation counts as failed and enters through the failure
path that already existed (it is noted and goes on as if there were no cache).

- **In the result cache**, each call to the cache and to `keep` is awaited `operationMs` (5 s
  by default) and each call to the file store `fileOperationMs` (30 s, the deadline each S3 call
  already has). They are two because what is awaited before computing comes out of the query's
  time (ADR 0041), and a large file legitimately takes longer than an entry.
- **In the app**, `readEpochs` and `invalidateQueryCache` use the cache with a deadline
  (`createDeadlineCache`, 10 s by default). If it does not respond, the query goes on without cache, as with
  any other failure, and invalidating fails instead of staying waiting.
- **The cache with a deadline is not passed to the result cache**, and the factory does not put it for
  everyone. Behind that deadline a hanging operation looks finished while it goes on occupying its
  connection: the cap of point 2 would stop counting the real renewals, and the late claim
  below could not be released. A first version of this fix put it in the factory and was
  discarded for that.

**The operation is not canceled: it stops being awaited.** It may arrive anyway, later. What happens:

| What arrives late                  | What happens                                                                                                                                                                                                                                                                           |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The claim (`setIfAbsent`) and wins | It would stay in the name of an owner nobody renews. Whoever launched it releases it when it responds, with its owner; also if it responded with an error. If it never responds, it expires in `leaseMs`.                                                                              |
| The claim and loses                | Nothing: the claim is another's and is not touched.                                                                                                                                                                                                                                    |
| The read (`get`, the file)         | Nothing: nobody awaits it.                                                                                                                                                                                                                                                             |
| Saving the result (`set`)          | The same result stays saved with the `storedAt` it brought. It is not delivered beyond its policy: validity is measured on reading, from `storedAt`.                                                                                                                                   |
| The file of a large result         | It is left without an entry and the cleanup deletes it. If meanwhile another request saved its own for the same key, it overwrites it: the entry brings the length and fingerprint of its file, so if they differ it is "there is no result" and it is computed again, never bad data. |
| The final release                  | It releases then. If it never arrives, the claim expires in `leaseMs`.                                                                                                                                                                                                                 |
| The new generation (invalidating)  | What is saved is invalidated then. It never revives anything.                                                                                                                                                                                                                          |

**What it assumes, and what happens if it fails.**

- That a healthy operation takes less than its deadline. If a healthy one takes longer, it counts as failed: it is
  computed again or not saved. Slower, never a datum lost or crossed.
- The deadlines add up. With the whole cache not responding, a request waits at most 10 s
  before computing (the look and the claim; 15 s if besides it gets the second look) and 15 s
  after (`keep`, saving and releasing), plus the 10 s of the generations, and 30 s for each call
  to the file store that does not respond. Before it was forever.
  What comes before computing comes out of the query's time: with a `QUERY_TIMEOUT_SECONDS` smaller
  than that sum, the query may end by time. Whoever waits for another may go past their
  deadline by one operation, no more.
- The cleanup (`pruneResultFiles` and `prune`) still has no deadline: it does not run inside a request and
  deleting a lot legitimately takes long. It is in the minor ones.

**Tests** (`result-cache.test.ts`, `deadline.test.ts`, the app's `query-cache.test.ts`): one per
operation that does not respond, the claim that arrives late and wins, the one that comes back with an error, the one that
loses (all three with both adapters), whoever waits for another, and `read`, `put` and `evict`. All
fail without the fix, by hanging. Those that put a short deadline use the in-memory cache as a
base, so that the only thing that can expire it is the operation the test leaves without response; those
of Postgres carry deadlines of seconds.
Twenty-nine changes to the fix of points 1 and 2, one at a time and without leaving them in the repo: all
twenty-nine fail.

### 2. Serious, fixed: renewals without response piled up without a cap

Each heartbeat launched a renewal even if the previous ones had not come back. With a
real Postgres, a pool of 10 like the app's and the claim's row taken by another
connection, a single request occupied all 10 connections in 2.5 s, left 14 requests waiting for a connection
(56 a while later) and another part of the app unable to query; and `serve` did not return, because
saving the result had no connection either.

**Fix:** with three renewals without response no other is launched, and it is noted once
(`result_cache.renew_stalled`). Three heartbeats are a whole lease of the claim: if in that while none
responded, launching more does not save it. The cap counts responses, not time: as soon as one
comes back, well, badly or late, the following heartbeat renews again. The same reproduction with the
fix: 3 connections taken, none waiting, the other query answers and `serve` returns.

**What it assumes, and what happens if it fails.** While there are three without response the claim is not renewed and
may expire: another takes it and computes the same alongside. It is one query too many, never someone else's
result, and it is what already happened if renewals did not arrive. The decision ("one that does not
finish does not hold back the following ones") still holds up to two hanging ones; its test passes without touching it.

### 3. Serious, open: the Postgres adapter does not cut its operations

_(It was fixed in another change: see ADR 0088. What follows is what was left noted here.)_

The deadlines above make nobody wait forever, but they do not release what the operation
has taken. A query to the database that does not respond goes on with its pool connection until the
database answers or the operating system cuts the socket, and asking for a connection from a full pool waits
without a deadline. A request can no longer occupy more than three connections with renewals, plus the few
of its main path; several at once against a database that does not respond can occupy the whole
pool. That holds for the whole app, not only for the cache: any query through that pool does the
same.

It was not fixed here because the robust way out belongs to the pool, which migrations, the
store and everything else share, and a deadline only for the cache over the same pool would leave the cause.
**Proposal**, for an issue of its own (it touches `packages/db/src/client.ts`, and because of the store and the
migrations it is of level N4):

1. `connectionTimeoutMillis` on the pool: asking for or opening a connection with a deadline, and an error instead of
   endless waiting.
2. `keepAlive` with a short first notice: a connection whose network died without warning ends with an error
   when the system gives it for dead, instead of never.
3. A client deadline per query (`pg`'s `query_timeout`, which on expiry closes the connection and
   frees its place) for short queries. It does not fit for the whole pool as is: the store's loads
   and the migrations run long. Either a separate pool for the short, or the deadline per
   query. `statement_timeout` alone is not enough: it depends on the server responding.
4. With a test of each: the row taken by another connection (as in this review's tests)
   and a proxy that stops passing bytes without closing.

### Minor ones (they go to an issue, they were not fixed here)

1. Three pieces of the fix of point 10 have no test that fixes them: releasing when a
   renewal (not a take-back) comes back successfully with the request already closed; looking at the closing before
   the second look (without it the result is the same, with one operation too many); and not noting
   `lease_lost` after the closing.
2. The test "una renovación que nunca responde…" uses the real clock with `leaseMs: 300`: its
   `get(flight)` also gives `undefined` by pure expiry if the machine takes more than 300 ms.
   It never fails falsely, but in that run it would not see that the final release is missing. Another thirteen
   tests do see it.
3. The body and this ADR say that four tests fail with main; there are five.
4. `pruneResultFiles` and `Cache.prune` have no deadline: if the cache or the store do not respond, the
   hourly cleanup stays waiting. It is not a request; one has to see what deadline the tick gives it.
5. `operationMs`, `fileOperationMs` and the 10 s of the generations are values of the code, like
   `leaseMs`. If an installation needs others, they move to configuration (proposal).
6. There is no end-to-end test of an app query with the cache not responding: there are
   those of each piece (`serve`, `readEpochs`, `invalidateQueryCache`).

### For the tasks that follow (added to the above)

- **Task 29 (Redis).** The client's `commandTimeout` is still needed: it is what releases what
  the operation has taken. The deadlines of this review are the safety net behind, on the side of
  whoever waits. The adapter is passed to `createResultCache` as is, without `createDeadlineCache`.
- Whoever uses the cache directly from a request wraps it with `createDeadlineCache`. Whoever
  claims with `setIfAbsent` and puts a deadline on that wait has to release the claim that arrives
  late, as `serve` does.
