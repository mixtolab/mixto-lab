# 0130. Those who wait receive the calculation they waited for

Date: 2026-11-23. Status: accepted, reviewed. Fix (N3, serious one 1 of boundary F1-3), with the team's
decision of 23-Nov-2026: **those who were waiting receive that calculation**, and nothing expired enters the
cache for the requests that arrive afterwards. It corrects a point of
[ADR 0109](0109-the-cache-is-dated-at-the-start-in-one-place.md). It follows
[ADR 0041](0041-result-cache.md) (the result cache), [ADR 0075](0075-the-cache-claim-has-an-owner.md) (the claim
with an owner), [ADR 0097](0097-the-cache-in-redis.md) (Redis can lose keys) and
[ADR 0111](0111-serve-and-refresh-and-the-catalog-in-the-editor.md) (serving what is expired, and `refresh`). It
does not touch sensitive paths: `packages/platform/src/result-cache/` is not on the list, and the new suites are
new files of `testing/`. What is marked as a proposal was not asked for. It went through a review of its own, by
order of the orchestrator: two serious findings, fixed (see "Changes from the review").

## What was happening

Since ADR 0109, what expires while it is being calculated is not saved. Those waiting for whoever was
calculating only looked at the cache: they found nothing, the first one claimed, calculated again and did not
save either. The queries went in a queue, one whole one after another; with the query deadline, the last ones
failed on time. The F1-3 report measured it: twenty requests, two instances, a calculation longer than the
policy: twenty queries and 16 of 20 over time; through the engine, five requests with a 2.5 s deadline: 3
queries to the source and 3 rejected. ADR 0109 took it as accepted ("one query too many is accepted"); it was
not one: it was one for each request that was waiting.

## Decision

1. **Whoever calculates leaves a delivery, and those who were waiting receive it.** On finishing, before
   releasing the claim, the one who calculated writes in the same cache adapter (memory, Postgres or Redis: that
   of ADR 0012) an entry `qdeliver/<espacio>/<huella>/<dueño>` with the same thing they return: the value,
   compressed, with `storedAt` = the start of the calculation. It holds between instances because it goes
   through the shared adapter; nothing depends on being in the same process.
   - **Always, not only if it did not enter `qres/`.** A calculation can finish with less life left than one
     round of waiting: the entry is saved and expires before whoever waits looks again. The delivery does not
     depend on the life of the entry. What was born expired, what `keep` did not allow to be saved and what a refresh
     returns (`refresh` shares `leader`) are also published: a reader may be waiting for the claim of a refresh.
   - **The same thing the first one returns.** If whoever won the claim found something in force in `qres/` on
     looking again, that is what they deliver. **They do not publish again the delivery of another calculation**
     they received on winning the claim (they were waiting for X, X finished, they won): that calculation
     already finished, and while this request holds the claim nobody calculates, so a request arriving then
     would receive a result from before it arrived. Those who were waiting for X already look at X's delivery
     before moving to a new owner.

2. **A request that waits knows which calculation it is waiting for by the owner of the claim.** The claim
   already has an owner (a UUID per attempt, ADR 0075). Whoever sees it taken reads it with `cache.get` and waits
   for that owner's delivery. If the owner changes (the claim expired and another calculates), it first looks at
   the delivery of the previous one and then moves to the new one. If two calculate at once (a lost claim), there
   are two deliveries with two names and each wait receives only that of its owner: never a mix. An owner that is
   not shaped like a UUID is ignored: it waits as before.
3. **A request that arrives after the calculation finished cannot read it, and calculates again.** Three things
   together:
   - The delivery is not a cache entry: a new request only reads `qres/` (and `qstale/`), where nothing expired
     ever enters. Only whoever learned the owner gets to `qdeliver/`.
   - The owner is only learned by looking at the live claim, and the delivery is published **before** releasing
     it. Whoever saw the claim set and the delivery not yet published arrived during the calculation. It does not
     depend on any clock of the instances (except the case of the late delivery, further down).
   - If releasing the claim fails and it stays set until `leaseMs`, a newcomer would see an owner with its
     delivery already published. The rule: **only a delivery that was not there on the first look, made after
     reading the owner, is accepted.** If it was already there, that calculation finished before the request
     arrived: it releases that claim (`releaseIfOwner`, with the owner, which only touches its own) and
     calculates. That look is only at the delivery entry and has three answers (since the review): it was there,
     it was not, or it could not be known. With "could not be known" that owner is not adopted and the next round
     looks again.
   - Whoever wins the claim looks again at the delivery of the owner they were watching before calculating: it
     closes the race "I looked, it finished, I claimed".
4. **If the calculation fails or is cancelled nothing is published.** The claim is released, and those who were
   waiting do not receive its error: one claims and calculates their own, and the others wait for that one, each
   within their own deadline. With the source down, each one tries and fails on their own, in a queue, as before
   this fix (it stays open).
5. **What cuts the wait: nothing.** The key hash (`queryCacheDigest`) carries the invalidation generation, the
   dataset version, the access decision of the requester and the connection secrets. Invalidating only raises
   the generation (it deletes no entries); publishing a version or changing a permission changes the hash. New
   requests after the cut have another hash, another claim and another calculation. The first one receives, in
   all three cases, their calculation read on starting (`runQuery` checks nothing on finishing) and saves it
   under the old hash, which nobody asks for again. Those who were waiting already had that hash: they receive
   the same as the first one, no more and no less. Three cases through the engine test it.
6. **What whoever waited receives.** `origin: "cache"` (the documentation already said "what another request
   that was calculating it left"), `ageSeconds` from the start of the calculation, the true `expiresAt` (it may
   be in the past, the same as that of a `computed` that was not saved), `stale: false` and without refresh.
   Their history row is that of an answer from the cache (`from_cache`, without bytes read from the source). A
   test through the engine pins it down.

## What cleans what is delivered, and when

- **The entry** lives `deliveryMs` (30 s by default), counted by the adapter: Redis expires it by itself; in
  Postgres it is ignored on reading and `prune()` of the hourly task deletes it; in memory, with its clock. The
  Postgres row does not last 30 s: it lasts until the next `prune()`, at most one hour.
- **The file of a large result** belongs to the delivery
  (`qdeliver/<espacio>/<huella>/<dueño>.json.gz`, with size and sha256). That of `qres/` is not shared: a
  delivery born expired could overwrite the file a valid entry or its `qstale/` copy points to, and the cleanup
  could delete a file without an entry before it is picked up. `pruneResultFiles` also lists `qdeliver/` and
  deletes the files whose delivery is no longer there (the same grace as those of `qres/`: one written before
  its entry can be deleted in a window of milliseconds, and whoever was waiting calculates). What it returns
  still counts only those of `qres/`.
- **Everything that deletes or lists by prefix**, and whether `qdeliver/` needs it:
  - `evict`: no. It deletes the entry, the expired copy and the file of a key; deliveries cannot be enumerated
    by key (their name carries an owner) and they live `deliveryMs`. Nobody calls it outside tests.
  - Invalidating: it touches no entries (it raises a generation). What is delivered under the old hash is only
    received by whoever was already waiting for that hash.
  - The deletion of a workspace: there is none that touches `qres/`, `qstale/` or `qflight/`; what is saved of a
    deleted workspace expires by itself, and its files are cleaned by `pruneResultFiles`. `qdeliver/` follows
    the same path.
  - `pruneResultFiles`: yes, it already does it (above).
  - `prune()` of each adapter: it does not change. It deletes what is expired by key, without looking at
    prefixes.
- **If it is lost** (Redis evicts it, it expires before whoever was waiting arrives, the file is not there or
  does not match), whoever was waiting does not find it and, with the claim free, calculates. It is one query
  too many **in total** (the first one that claims; the others wait for that one), never the result of another
  calculation or an expired one for a new request. A file that does not match (different size or sha256) counts
  as lost: it is never delivered.

## `deliveryMs` against the wait

It only works if whoever waits looks within that deadline. One round of waiting is: one claim attempt, the read
of the owner, that of the delivery, one sleep of at most `pollMs.max` (250 ms by default) and the look at the
cache. With a healthy service they are milliseconds plus 250 ms: 30 s are more than a hundred rounds. Each
storage operation goes with `bounded` (`operationMs`, 5 s; files, `fileOperationMs`, 30 s): if the service
answers just before its deadline in each one, a round can come close to 30 s, and there the delivery can expire
before it is looked at. Then whoever was waiting calculates: one query too many. That is why it is a deadline and
not an assumption of correctness: if it fails, it calculates, it does not deliver something else. A test uses a
delivery that lives less than one round (`deliveryMs: 1`) and states queries too many, no data of others and no
error.

## What it costs (measured)

Counted with a cache that counts its calls, over the code from before and that of now (a one-second query,
policy of 10 minutes):

| Case                 | Before                         | Now                                |
| -------------------- | ------------------------------ | ---------------------------------- |
| Without waits, small | 1 `set`, 2 `get`               | **2 `set`**, 2 `get`               |
| Without waits, large | 1 `set`, 1 file written        | **2 `set`, 2 files written**       |
| 19 waiting, 1 s      | 154 `get`, 134 claims, 1 `set` | **420 `get`**, 134 claims, 2 `set` |

- Each calculation adds **one write** to the cache (a Postgres row, until the next `prune()`; with the default
  inline cap of 256 KB compressed, ≈ 340 KB at most per row), and **one more file** if the result is large. It is
  per calculation, not per request.
- Each round of a wait does two more reads (the owner and their delivery): from 1 to 3 `get` per round. The
  claims (one `setIfAbsent` per round) do not change. With "serve and refresh" on, a round already read two
  keys: it goes from 2 to 4 (measured in the review: 288 and 554 `get` with 19 waiting).
- The delivery is written before answering whoever calculated and before releasing the claim: it adds that write
  (and that of the file, if it is large) to their answer and to the wait of the others, also when before nothing
  was written (born expired, `keep` false). Each one with its deadline (`operationMs`, `fileOperationMs`).
- An alternative that was not taken: publishing only if somebody said they are waiting (a mark those waiting
  renew). It saves the write of the case without waits, but adds a piece with its own window (whoever signs up
  after the one calculating looked).

## What is assumed, and what happens if it fails

- **It is assumed that whoever waits picks up the delivery within `deliveryMs`.** If not, they calculate.
- **It is assumed that the adapter meets ADR 0075** (`setIfAbsent` atomic, the value of the claim is the owner):
  it is what allows reading the owner. If the value is not a UUID, it waits as before.
- **Windows of one query too many**, never of another's data. The orchestrator decided them on 23-Nov-2026 (the
  team does not need to approve them):
  - Whoever arrives right as the claim is released is a new request and calculates. Example: the claim is still
    set and the delivery was already published when that request first looks at the owner: it sees the already
    published delivery, releases the claim and calculates. It is the same as if it had arrived an instant later.
    The size of the window is that of a trip to the cache around the end of the calculation.
  - Whoever, on first looking at the claim, finds it free or already of another calculation, did not know the
    owner that had just finished: they cannot receive their delivery and calculate, or wait for the new owner.
    Closing this window entirely asks for those who wait to sign up (see above).
- **A delivery that is written late.** If the write of the delivery goes past its deadline (`operationMs`), it is
  taken as failed, the claim is released and whoever was waiting calculates. The write can arrive all the same
  later: it is deleted as soon as it answers (like the claim of `claim`, ADR 0075). If besides releasing the
  claim fails and it stays set until `leaseMs`, a request that arrives in that window sees an owner without a
  delivery, and would receive it if the write lands and the request reads it before it is deleted. **This window
  does not end in one query too many: it ends in a new request receiving a calculation that finished before it
  arrived** (at most `leaseMs` before, 15 s). It is the only one left like this. They are not two loose
  failures: the same stumble of the connection of whoever calculated can leave in the air the write of the
  delivery and the release of the claim. It cannot be closed from whoever arrives: the two signals with which
  whoever calculated says "I finished" (the delivery and the release) are both unconfirmed, and for whoever
  looks at the claim it looks the same as a calculation under way. The review leaves it as an assumption, with
  this wording.
- **Two calculations at once** (a lost claim): each wait receives what belongs to its owner; the one that
  finishes late leaves a delivery nobody picks up and that expires by itself.
- **The cache clock belongs to the service** (ADR 0075 and 0097) for the life of the delivery; that of the app
  only dates `storedAt` (the start of the calculation, as always).

## What does not change

The team's decision of 22-Nov-2026: nothing expired enters the cache, `storedAt` is the start of the calculation
and the dating suite (`testing/result-cache-dating.ts`) stays the same and green with the three adapters.
Neither does the `ResultCache` contract nor `query-run*.ts` change.

## For the tasks that follow

- Whoever adds another path that calculates behind a claim has to go through `leader`: that is where the delivery
  is published. A path that claims and calculates on its own leaves those waiting without their calculation.
- Whoever changes the name or the content of the claim has to keep that its value is the owner (a UUID),
  because from there it is read which calculation is being waited for.
- The queue of failures with the source down (each wait fails on its own, in a queue) is another change.
- If it is ever needed to close the windows above, the way out is for those who wait to sign up with a mark they
  renew; this ADR describes it and does not take it.
- Tests that count writes of the result cache must count the delivery: one more write per calculation.

## Tests

`testing/result-cache-delivery.ts`, run with memory and with Postgres
(`result-cache/result-cache-delivery.test.ts`) and with Redis (`result-cache-delivery-redis.test.ts`), with two
instances over the same service, and once more in memory with the second instance slow (since the review).
Through the engine, in `apps/web/src/server/query-cache.test.ts`: five requests with a 2.5 s deadline, what the
answer of whoever waited says and their history row, and the three cuts (invalidating, publishing a version,
changing a permission). Each rule was broken on purpose and its test went red; the PR notes it.

## Changes from the review

A review of its own (Fable 5.2, high effort, 2026-11-24), review PR over `claude/arreglo-456`. The two
reproductions of the F1-3 report were repeated with main's code and with the PR's. With main: 20 queries and 16
of 20 over time; through the engine, 3 queries, 2 fulfilled and 3 rejected. With the PR: one query and nobody
fails. The review tried to get somebody to receive a piece of data that does not belong to them or the cache to
serve something expired. It found two serious ones, both fixed.

### 1. A first look that fails counted as "it was not there" (serious, of the phase)

The rule of decision 3 ("only a delivery that was not there on the first look is accepted") is the only thing
that separates whoever was waiting from whoever arrives later with the claim of a finished calculation still
set. That claim stays set by more than one path: releasing it fails, or a renewal lands after the close and
takes it again. The look used the same read that delivers the result, which returns "there is none" both if the
delivery is not there and if it could not be read: the cache failed or went past its deadline, or the file of a
large result did not come. With that, whoever arrived later adopted the owner and on the next look received the
calculation, with `origin: "cache"` and past its policy: a 100 s calculation with a 60 s policy, delivered to a
request that arrived when it had already finished. It is what the issue asks never to happen. It does not cross
workspaces, versions or permissions: the hash is the same.

**Fix:** the first look (`published`) looks only at the entry and answers it was there, it was not, or it could
not be known. With "could not be known" the owner is not adopted, and the next round looks again. A present entry
counts as published even if its file is missing or does not match: that calculation already finished all the
same. Along the way, that look no longer downloads the file of a large result to discard it.

**What happens if the look keeps failing:** nobody is adopted and it waits for the claim to expire (`leaseMs`),
as with a dead process before this fix. Whoever was waiting and could not look in time may find the delivery
already published when they finally look, and calculates: one query too many.

**Tests** (in the suite, with the three adapters): the read of the entry fails once; it can never be done (it
waits for the claim to expire and calculates, without error); and with a large result, the file fails or does not
show up yet. Without the fix 12 of 104 fail.

### 2. The suite passed only if the machine made it (serious, of maintenance)

The issue asks for tests "without services or luck", and the suite said its only real-time measure was one. It
was not so. In twelve tests the calculation slept 20 to 100 ms and the test passed only if all the other
requests managed to look at the owner in that while. Two of them also depended on the crossing between two
connections: a read that went out before publishing or saving and arrived afterwards. With the PR's
`result-cache.ts` the suite failed by itself in 3 of 34 runs, each time a different test:

- 2 of 8 with the machine occupied by other threads (load average close to 10). In those eight the suite already
  carried at the end the new tests of the review; those that failed were among the PR's.
- 1 of 10 with the machine loaded on purpose, with the PR as it was.
- 0 of 16 when calm, with the PR as it was.

With one of the two instances 30 to 40 ms slower per operation, the PR's suite always fails: 7 or 8 of 21,
among them the reproduction of the report.

**Fix:** in a burst each request runs in its own instance, over a client that counts the claims it loses, and
the calculation finishes when each of the others has lost its own twice since the calculation started
(`crowd`): it did a whole round waiting for it, and between one lost claim and the next it looked at the owner
and their delivery. No pause is left on which a result depends; that of the deadline of five calculations stays,
because it measures a real deadline. The test of the short delivery repeats the read that crossed with a
publication, and that of the short life moves the clock on saving. The suite also runs in memory with the second
instance slow, so that a new pause always fails and not sometimes. In `query-cache.test.ts`, each of the two
requests that wait runs in its instance: before, two lost claims were counted, which could be of the same one.

> Note of 26-Nov-2026 ([ADR 0168](0168-tests-that-failed-on-a-loaded-machine.md)): the second slow instance no
> longer sleeps 30 ms per operation: it goes 50 turns of the event loop behind. With that a new pause no longer
> fails there for being slow; now a test that reads the suite stops it and demands that its lines with a clock be
> only those declared there (a 60 ms window and the round of a wait by condition, besides its function). That of
> the deadline of five calculations no longer measures a real deadline: the result cache receives the clock it
> counts `waitMs` with (`waitClock`), and in that test each calculation moves it forward 200 ms.

**With main's code the reproductions stay red for what they state**, which is what the issue asks: "twenty
requests… one query" gives 20 queries, and that of the deadline of five calculations, 15 or 16 of 20 over time.
The wait looks at no read of the delivery on purpose: a first version of `crowd` waited for the others to read
the delivery, and with main's code, which never reads it, the test hung until its deadline instead of showing the
20 queries. Of the 104 tests, 92 fail with main's `result-cache.ts`.

The suite went from 63 to 104 tests. With the three adapters it takes some 4 s (before, some 6); the slow
instance adds some 13 s.

### What was checked and did not fail

- **The owner of the delivery.** Whoever waits for the second of two consecutive calculations does not read the
  delivery of the first: they only know the owner they saw in the claim. If the first one publishes late, only
  those who saw them calculate receive it. Whoever wins the claim and takes over does not publish.
- **What changes while it is being calculated** (invalidating, publishing a version, removing a permission).
  Those who were waiting had the hash from before the cut and receive what the first one does. Main already did
  the same when the calculation fit in the policy: whoever was waiting read the entry saved under the old hash.
  It does not belong to this PR.
- **Workspaces.** The key carries the workspace and the hash; a delivery that points to another file is not
  followed (`unpack`, with its test from main). There is no deletion of a workspace that touches the cache.
  `evict` has nobody who calls it outside tests.
- **Clocks.** The life of the delivery is counted by the service. That a delivery is accepted does not depend on
  any clock: it depends on the first look. A clock that runs ahead lengthens or shortens the life of a delivery,
  it does not let it be served to whoever arrived later.
- **The large file.** It is read only once, and the size and sha256 are checked on those same bytes.
- **The cost.** Measured again with a cache that counts: 1 `set` and 2 `get` become 2 and 2; with a large result,
  from 1 file to 2; with 19 waiting, 154 `get` become 420, with 134 claims in both cases. It matches the table.
  What the table did not say was added above.
- **The gate.** On the tip of the PR (`6e41d46`) against `026a3a5`, the main the branch brings (`origin/main`
  only moved forward a document): 254 tests in new or changed files, 58 fail with main's code; of main's ones one
  fails with the PR's code, the declared one; none disappears. Those figures match the PR's. The run came out
  red, because of the review and not of the PR: phase P runs on the tree on disk and picked up four loose
  reproductions of the review that fail on purpose (P: 5,936 tests and 4 fail; without those eight loose tests
  they are the PR's 5,928, without any failure). The gate figures on the tip of the review go in its PR.
- **Codex** did not review the PR: the account reached its limit. It left no findings.

### Rules broken on purpose

Each one went red with the final suite: `decide` without looking at the delivery of the owner it was watching;
accepting the delivery that was already there on the first look; the one taking over publishing; `follow` without
looking at the delivery of the previous owner (before the review no test marked it; now, a new one); "could not
be known" taken as "it was not there", and taken as "it was there". And three of the PR's whose test was
rewritten: delivering only if it was not saved, delivering only if `keep` allowed it to be saved, and not delivering
what was born expired.

### Minor ones (not fixed here)

1. No test fails if whoever waits stops looking at the delivery on waking up (`serve`, after the sleep). Without
   that look, with a claim that was not released, those waiting would receive it only when the claim expired.
2. The Postgres row of a small delivery (up to some 340 KB) and the file of a large one last until the hourly
   cleanup, one per calculation. A dataset with a one-second policy and continuous queries leaves up to 3,600 per
   hour. Whoever calculates could delete them once `deliveryMs` has passed.
3. Whoever finds something in force on winning the claim (and a refresh that had nothing to refresh) compresses
   and writes that result again as a delivery, even if nobody is waiting for it.
4. If listing `qdeliver/` fails, `pruneResultFiles` throws and the count of the `qres/` files it already deleted
   is lost.
5. Whoever waits can go past their deadline by more than before: a round does up to three more reads before
   looking at their deadline and their signal again.
6. With different clocks between instances, whoever waits may receive through the delivery an entry valid for
   whoever won the claim and already expired for them. In main they kept waiting.
7. Phase P of the gate runs on the tree on disk and includes untracked files: a loose reproduction turns it red.
   It belongs to the tool, not to this PR.
