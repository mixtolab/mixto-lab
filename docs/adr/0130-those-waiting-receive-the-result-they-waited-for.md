# 0130. Those who wait receive the calculation they waited for

Phase and task: F1

Date: 2026-11-23. Status: accepted, reviewed. Fix (N3, serious finding 1 of boundary F1-3), following
the team's 23-Nov-2026 decision: **those who were waiting receive that calculation**, and nothing
expired enters the cache for later requests. It corrects a point of [ADR
0109](0109-the-cache-is-dated-at-the-start-in-one-place.md). It follows [ADR 0041](0041-result-cache.md)
(the result cache), [ADR 0075](0075-the-cache-claim-has-an-owner.md) (the claim with an owner), [ADR
0097](0097-the-cache-in-redis.md) (Redis can lose keys) and [ADR
0111](0111-serve-and-refresh-and-the-catalog-in-the-editor.md) (serving expired results, and `refresh`).
It does not touch sensitive paths: `packages/platform/src/result-cache/` is not on the list, and the new
suites are new files in `testing/`. Anything marked as a proposal was not requested. At the
orchestrator's request it had its own review: two serious findings, both fixed (see "Changes from the
review").

## What was happening

Since ADR 0109, a result that expires while being calculated is not saved. Requests waiting on the
calculation only checked the cache: finding nothing, the first one claimed it, recalculated and did not
save either. Queries ran serially, each in full, and with the query deadline the last ones timed out.
The F1-3 report measured it: twenty requests, two instances, a calculation longer than the policy:
twenty queries and 16 of 20 timed out; through the engine, five requests with a 2.5 s deadline: 3
queries to the source and 3 rejected. ADR 0109 accepted this ("one query too many is accepted"); it was
not one, but one per waiting request.

## Decision

1. **Whoever calculates leaves a delivery, and those who were waiting receive it.** On finishing, before
   releasing the claim, the calculating request writes to the same cache adapter (memory, Postgres or
   Redis, from ADR 0012) an entry `qdeliver/<espacio>/<huella>/<dueño>` with exactly what it returns:
   the compressed value, with `storedAt` = the calculation's start. It works across instances because it
   goes through the shared adapter; nothing depends on sharing a process.
   - **Always, not only when it did not enter `qres/`.** A calculation can finish with less remaining
     life than one wait round: the entry is saved and expires before the waiter looks again. Delivery
     does not depend on the entry's life. Results born expired, ones `keep` did not allow saving and
     refresh results (`refresh` shares `leader`) are published too: a reader may be waiting on a
     refresh's claim.
   - **Exactly what the first one returns.** If the claim winner finds a valid entry in `qres/` on
     rechecking, it delivers that. **It does not republish another calculation's delivery** received on
     winning the claim (it was waiting for X, X finished, it won): that calculation already finished,
     and while this request holds the claim nobody calculates, so a request arriving then would receive
     a result from before it arrived. Requests waiting for X check X's delivery before moving to a new
     owner.

2. **A waiting request identifies its calculation by the claim's owner.** The claim already has an owner
   (a UUID per attempt, ADR 0075). A request that finds it taken reads it with `cache.get` and waits for
   that owner's delivery. If the owner changes (the claim expired and another request calculates), it
   first checks the previous owner's delivery, then switches. If two calculate at once (a lost claim),
   there are two differently named deliveries, and each waiter receives only its owner's: never a mix.
   An owner not shaped like a UUID is ignored: it waits as before.
3. **A request arriving after the calculation finished cannot read it, and recalculates.** Three things
   combine:
   - The delivery is not a cache entry: a new request only reads `qres/` (and `qstale/`), where nothing
     expired ever enters. Only a request that learned the owner reaches `qdeliver/`.
   - The owner is learned only from the live claim, and the delivery is published **before** releasing
     it. Whoever saw the claim held and no delivery yet arrived during the calculation. No instance
     clock is involved (except the late-delivery case below).
   - If releasing the claim fails and it stays held until `leaseMs`, a newcomer would see an owner whose
     delivery is already published. The rule: **only a delivery that was not there on the first look,
     made after reading the owner, is accepted.** If it was already there, that calculation finished
     before the request arrived: it releases that claim (`releaseIfOwner`, with the owner, which only
     touches its own) and calculates. That look is only at the delivery entry and has three answers
     (since the review): it was there, it was not, or it could not be known. With "could not be known"
     the owner is not adopted and the next round checks again.
   - The claim winner rechecks the delivery of the owner it was watching before calculating: this closes
     the "I looked, it finished, I claimed" race.
4. **If the calculation fails or is cancelled, nothing is published.** The claim is released and waiters
   do not receive the error: one claims and calculates its own, and the others wait for that one, each
   within its own deadline. With the source down, each tries and fails on its own, serially, as before
   this fix (still open).
5. **What cuts the wait: nothing.** The key hash (`queryCacheDigest`) includes the invalidation
   generation, dataset version, the requester's access decision and the connection secrets. Invalidating
   only bumps the generation (no entries deleted); publishing a version or changing a permission changes
   the hash. Requests arriving after the change have another hash, claim and calculation. The first one
   receives, in all three cases, its calculation as read at the start (`runQuery` checks nothing at the
   end) and saves it under the old hash, which nobody requests again. Waiters already had that hash:
   they receive what the first one does, no more, no less. Three cases through the engine test it.
6. **What a waiter receives.** `origin: "cache"` (already documented as "what another request that was
   calculating it left"), `ageSeconds` counted from the calculation's start, the true `expiresAt`
   (possibly in the past, as with an unsaved `computed`), `stale: false` and no refresh. Its history row
   is that of a cache answer (`from_cache`, no bytes read from the source). A test through the engine
   pins it down.

## What cleans what is delivered, and when

- **The entry** lives `deliveryMs` (30 s by default), timed by the adapter: Redis expires it itself;
  Postgres ignores it on read and the hourly task's `prune()` deletes it; memory uses its clock. The
  Postgres row lasts not 30 s but until the next `prune()`, at most one hour.
- **A large result's file** belongs to the delivery (`qdeliver/<espacio>/<huella>/<dueño>.json.gz`, with
  size and sha256). The `qres/` file is not shared: a delivery born expired could overwrite the file a
  valid entry or its `qstale/` copy points to, and cleanup could delete a file without an entry before
  it is picked up. `pruneResultFiles` also lists `qdeliver/` and deletes files whose delivery is gone
  (same grace as `qres/`: one written before its entry can be deleted in a millisecond window, and the
  waiter calculates). Its return value still counts only `qres/`.
- **Everything that deletes or lists by prefix**, and whether it needs to handle `qdeliver/`:
  - `evict`: no. It deletes a key's entry, expired copy and file; deliveries cannot be enumerated by key
    (their names carry an owner) and live `deliveryMs`. Nothing calls it outside tests.
  - Invalidating: touches no entries (it bumps a generation). Deliveries under the old hash reach only
    those already waiting for it.
  - Workspace deletion: none touches `qres/`, `qstale/` or `qflight/`; a deleted workspace's entries
    expire on their own, and `pruneResultFiles` cleans its files. `qdeliver/` follows the same path.
  - `pruneResultFiles`: yes, it already does it (above).
  - Each adapter's `prune()`: unchanged. It deletes expired keys regardless of prefix.
- **If it is lost** (Redis evicts it, it expires before the waiter arrives, the file is missing or does
  not match), the waiter does not find it and, with the claim free, calculates. That is one query too
  many **in total** (the first to claim; the others wait for it), never another calculation's result or
  an expired one for a new request. A mismatched file (different size or sha256) counts as lost: it is
  never delivered.

## `deliveryMs` against the wait

It works only if the waiter looks within that deadline. One wait round is: a claim attempt, reading the
owner, reading the delivery, one sleep of at most `pollMs.max` (250 ms by default) and checking the
cache. With a healthy service that is milliseconds plus 250 ms: 30 s covers more than a hundred rounds.
Every storage operation is `bounded` (`operationMs`, 5 s; files, `fileOperationMs`, 30 s): if the
service answers just under each deadline, a round can approach 30 s, and the delivery can expire before
being read. Then the waiter calculates: one query too many. So it is a deadline, not a correctness
assumption: if it fails, the waiter calculates; it never delivers something else. A test uses a delivery
living less than one round (`deliveryMs: 1`) and asserts extra queries, no one else's data and no error.

## What it costs (measured)

Counted with a call-counting cache, before and after the change (a one-second query, 10-minute policy):

| Case                 | Before                         | Now                                |
| -------------------- | ------------------------------ | ---------------------------------- |
| Without waits, small | 1 `set`, 2 `get`               | **2 `set`**, 2 `get`               |
| Without waits, large | 1 `set`, 1 file written        | **2 `set`, 2 files written**       |
| 19 waiting, 1 s      | 154 `get`, 134 claims, 1 `set` | **420 `get`**, 134 claims, 2 `set` |

- Each calculation adds **one write** to the cache (a Postgres row until the next `prune()`; with the
  default inline cap of 256 KB compressed, ≈ 340 KB at most per row), and **one more file** if the
  result is large. Per calculation, not per request.
- Each wait round makes two more reads (the owner and its delivery): 1 to 3 `get` per round. Claims (one
  `setIfAbsent` per round) are unchanged. With "serve and refresh" on, a round already read two keys:
  now 2 to 4 (measured in review: 288 and 554 `get` with 19 waiting).
- The delivery is written before answering the calculating request and before releasing the claim: that
  write (and the file's, if large) adds to its response and the waiters' wait, even when nothing was
  written before (born expired, `keep` false). Each has its deadline (`operationMs`, `fileOperationMs`).
- Rejected alternative: publishing only if someone said they were waiting (a mark waiters renew). It
  saves the write in the no-waiter case but adds a piece with its own window (someone signing up after
  the calculator looked).

## What is assumed, and what happens if it fails

- **That waiters pick up the delivery within `deliveryMs`.** If not, they calculate.
- **That the adapter meets ADR 0075** (atomic `setIfAbsent`, the claim's value is the owner): that is
  what allows reading the owner. If the value is not a UUID, it waits as before.
- **Windows costing one extra query**, never someone else's data. The orchestrator settled them on
  23-Nov-2026 (no team approval needed):
  - A request arriving just as the claim is released is new and calculates. Example: the claim is still
    held and the delivery already published when it first reads the owner: it sees the published
    delivery, releases the claim and calculates. Same as arriving an instant later. The window is about
    one cache round trip around the end of the calculation.
  - A request that, on first checking the claim, finds it free or already held by another calculation
    never learns the just-finished owner: it cannot receive that delivery, and calculates or waits for
    the new owner. Closing this window entirely requires waiters to sign up (see above).
- **A late delivery write.** If the write exceeds its deadline (`operationMs`), it counts as failed, the
  claim is released and the waiter calculates. The write may still land later: it is deleted as soon as
  it answers (like `claim`'s claim, ADR 0075). If releasing the claim also fails and it stays held until
  `leaseMs`, a request arriving in that window sees an owner without a delivery, and would receive it if
  the write lands and it reads it before deletion. **This window does not cost an extra query: it gives
  a new request a calculation that finished before it arrived** (at most `leaseMs` earlier, 15 s). It is
  the only such window left. These are not two independent failures: one hiccup in the calculator's
  connection can leave both the delivery write and the claim release hanging. The arriving request
  cannot close it: both signals the calculator uses to say "I finished" (delivery and release) are
  unconfirmed, and to an observer of the claim it looks like a calculation in progress. The review keeps
  it as an assumption, in this wording.
- **Two simultaneous calculations** (a lost claim): each waiter receives its owner's; the late one
  leaves a delivery nobody picks up, which expires on its own.
- **The cache clock is the service's** (ADR 0075 and 0097) for the delivery's life; the app's only dates
  `storedAt` (the calculation's start, as always).

## What does not change

The team's 22-Nov-2026 decision stands: nothing expired enters the cache, `storedAt` is the
calculation's start, and the dating suite (`testing/result-cache-dating.ts`) is unchanged and green with
all three adapters. Neither the `ResultCache` contract nor `query-run*.ts` changes.

## For the tasks that follow

- Any new path that calculates behind a claim must go through `leader`, where the delivery is published.
  A path that claims and calculates on its own leaves waiters without its calculation.
- Changing the claim's name or content must keep its value as the owner (a UUID): that is how waiters
  learn which calculation they await.
- The serial failures with the source down (each waiter failing on its own) are another change.
- If the windows above ever need closing, waiters can sign up with a renewed mark; this ADR describes it
  but does not adopt it.
- Tests counting result-cache writes must count the delivery: one more write per calculation.

## Tests

`testing/result-cache-delivery.ts`, run with memory and Postgres
(`result-cache/result-cache-delivery.test.ts`) and Redis (`result-cache-delivery-redis.test.ts`), with
two instances over the same service, plus once in memory with the second instance slow (since the
review). Through the engine, in `apps/web/src/server/query-cache.test.ts`: five requests with a 2.5 s
deadline, a waiter's response and history row, and the three changes (invalidating, publishing a
version, changing a permission). Each rule was deliberately broken and its test went red; noted in the
PR.

## Changes from the review

A separate review (Fable 5.2, high effort, 2026-11-24), review PR on `claude/arreglo-456`. The F1-3
report's two reproductions were rerun on main and on the PR. Main: 20 queries and 16 of 20 timed out;
through the engine, 3 queries, 2 fulfilled and 3 rejected. PR: one query and no failures. The review
tried to make someone receive data not theirs or the cache serve something expired. It found two serious
findings, both fixed.

### 1. A first look that fails counted as "it was not there" (serious, of the phase)

Decision 3's rule ("only a delivery that was not there on the first look is accepted") is all that
separates a waiter from a later arrival seeing a finished calculation's claim still held. More than one
path leaves it held: releasing fails, or a renewal lands after closing and retakes it. The check used
the same read that delivers the result, which returns "there is none" both if the delivery is absent and
if it could not be read: the cache failed or timed out, or a large result's file did not arrive. So a
late arrival adopted the owner and on the next check received the calculation, with `origin: "cache"`
and past its policy: a 100 s calculation under a 60 s policy, delivered to a request arriving after it
finished. That is what the issue says must never happen. It does not cross workspaces, versions or
permissions: the hash is the same.

**Fix:** the first check (`published`) looks only at the entry and answers it was there, it was not, or
it could not be known. With "could not be known" the owner is not adopted, and the next round checks
again. A present entry counts as published even if its file is missing or mismatched: that calculation
has finished regardless. As a bonus, this check no longer downloads a large result's file just to
discard it.

**If the check keeps failing:** no owner is adopted and it waits for the claim to expire (`leaseMs`), as
with a dead process before this fix. A waiter that could not check in time may find the delivery already
published when it finally does, and calculates: one query too many.

**Tests** (in the suite, all three adapters): reading the entry fails once; it never succeeds (waits for
claim expiry and calculates, no error); with a large result, the file fails or has not yet appeared.
Without the fix 12 of 104 fail.

### 2. The suite passed only if the machine made it (serious, of maintenance)

The issue asks for tests "without services or luck", and the suite claimed only one real-time measure.
Not so. In twelve tests the calculation slept 20 to 100 ms, and the test passed only if every other
request managed to read the owner meanwhile. Two also depended on how two connections interleaved: a
read sent before publishing or saving that arrived after. With the PR's `result-cache.ts` the suite
failed on its own in 3 of 34 runs, a different test each time:

- 2 of 8 with the machine busy with other threads (load average near 10). In those eight the suite
  already included the review's new tests at the end; the failures were among the PR's.
- 1 of 10 with the machine deliberately loaded, PR unchanged.
- 0 of 16 when idle, PR unchanged.

With one instance 30 to 40 ms slower per operation, the PR's suite always fails: 7 or 8 of 21, including
the report's reproduction.

**Fix:** in a burst each request runs in its own instance over a client counting its lost claims, and
the calculation finishes once each of the others has lost its own claim twice since it started
(`crowd`): each did a full round waiting for it, reading the owner and delivery between lost claims. No
result depends on a pause; the five-calculation deadline one remains, since it measures a real deadline.
The short-delivery test repeats the read that crossed a publication, and the short-life one advances the
clock on save. The suite also runs in memory with the second instance slow, so a new pause fails always,
not sometimes. In `query-cache.test.ts`, each of the two waiting requests runs in its own instance:
before, two lost claims were counted, possibly from the same one.

> Note of 26-Nov-2026 ([ADR 0168](0168-tests-that-failed-on-a-loaded-machine.md)): the slow second
> instance no longer sleeps 30 ms per operation: it runs 50 event-loop turns behind. So a new pause no
> longer fails there for being slow; instead a test reading the suite stops it and requires its
> clock-dependent lines to be only those declared there (a 60 ms window and the condition-based wait
> round, besides its function). The five-calculation deadline no longer measures a real deadline: the
> result cache receives the clock it counts `waitMs` with (`waitClock`), and in that test each
> calculation advances it 200 ms.

**On main the reproductions still fail for the reason they state**, as the issue asks: "twenty requests…
one query" gives 20 queries, and the five-calculation deadline one, 15 or 16 of 20 timed out. The wait
deliberately checks no delivery read: a first version of `crowd` waited for the others to read the
delivery, and on main, which never reads it, the test hung until its deadline instead of showing the 20
queries. Of the 104 tests, 92 fail with main's `result-cache.ts`.

The suite grew from 63 to 104 tests. With three adapters it takes about 4 s (before, about 6); the slow
instance adds about 13 s.

### What was checked and did not fail

- **The delivery's owner.** A waiter on the second of two consecutive calculations does not read the
  first's delivery: it only knows the owner it saw in the claim. If the first publishes late, only those
  who saw it calculating receive it. A claim winner taking over does not publish.
- **Changes during a calculation** (invalidating, publishing a version, removing a permission). Waiters
  had the pre-change hash and receive what the first one does. Main already did this when the
  calculation fit within the policy: waiters read the entry saved under the old hash. Not this PR's.
- **Workspaces.** The key carries workspace and hash; a delivery pointing to another file is not
  followed (`unpack`, tested on main). No workspace deletion touches the cache. Nothing calls `evict`
  outside tests.
- **Clocks.** The service times the delivery's life. Accepting a delivery depends on no clock, only on
  the first check. A fast clock lengthens or shortens a delivery's life but never lets a later arrival
  get it.
- **The large file.** Read only once, with size and sha256 checked on those same bytes.
- **Cost.** Re-measured with a counting cache: 1 `set` and 2 `get` become 2 and 2; with a large result,
  1 file becomes 2; with 19 waiting, 154 `get` become 420, 134 claims in both. Matches the table. What
  the table omitted was added above.
- **The gate.** PR head (`6e41d46`) against `026a3a5`, the main the branch includes (`origin/main` moved
  only a document since): 254 tests in new or changed files, 58 fail with main's code; one of main's
  fails with the PR's code, the declared one; none disappears. These match the PR's figures. The run
  came out red because of the review, not the PR: phase P runs on the on-disk tree and picked up four
  loose review reproductions that fail on purpose (P: 5,936 tests and 4 fail; without those eight loose
  tests it is the PR's 5,928, no failures). The review head's gate figures go in its PR.
- **Codex** did not review the PR: the account hit its limit. No findings from it.

### Rules broken on purpose

Each went red with the final suite: `decide` not checking the watched owner's delivery; accepting a
delivery already present on the first check; the takeover publishing; `follow` not checking the previous
owner's delivery (no test caught it before the review; a new one does now); "could not be known" taken
as "it was not there", and taken as "it was there". Plus three of the PR's whose test was rewritten:
delivering only if unsaved, only if `keep` allowed saving, and not delivering born-expired results.

### Minor ones (not fixed here)

1. No test fails if a waiter stops checking the delivery on waking (`serve`, after the sleep). Without
   that check, with an unreleased claim, waiters would get it only when the claim expired.
2. A small delivery's Postgres row (up to about 340 KB) and a large one's file last until the hourly
   cleanup, one per calculation. A dataset with a one-second policy and continuous queries leaves up to
   3,600 an hour. The calculator could delete them after `deliveryMs`.
3. A request finding a valid entry on winning the claim (and a refresh with nothing to refresh)
   recompresses and writes it as a delivery, even with no one waiting.
4. If listing `qdeliver/` fails, `pruneResultFiles` throws, losing the count of `qres/` files already
   deleted.
5. A waiter can overshoot its deadline by more than before: a round makes up to three more reads before
   rechecking its deadline and signal.
6. With skewed instance clocks, a waiter may receive via delivery an entry still valid for the claim
   winner but expired for the waiter. On main it kept waiting.
7. The gate's phase P runs on the on-disk tree including untracked files: a loose reproduction turns it
   red. A tool issue, not this PR's.
