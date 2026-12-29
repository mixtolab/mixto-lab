# 0075. The cache claim has an owner: renew and release only if it is mine

Date: 2026-11-20. Status: accepted, reviewed (see "Changes from the review", at the end). Fix (N3, team decision 5 in another change). It carries a review of its own at the issue's request: it touches the result cache and the
cache contract. No route of `docs/templates/sensitive-routes.txt` changes. What is marked as a
proposal was not asked for.

## What was happening

The result cache (ADR 0041) claims a query with `setIfAbsent`, and whoever wins
renews it while computing and releases it on finishing. It renewed with an unconditional `set`, which also
changed the claim's value to `"renewed"`, and released with an unconditional `delete`. If
process A went more than 15 seconds without renewing, its claim expired and B took it. On coming back, A
renewed on top of B's claim (and left it in nobody's name) and, on finishing, deleted it. A
third one C got in and computed the same again. ADR 0041 accepted it ("one query too many,
never someone else's result") because the cache contract had no "renew or delete if it is mine".

## Decision

The `Cache` contract adds two operations. Both compare and write in a single atomic step,
the same as `setIfAbsent`:

- `renewIfOwner(key, owner, { ttlMs })`: if the key exists, is in force and its value is `owner`,
  it gives it `ttlMs` more from now, **without changing its value**, and returns `true`. In any other
  case it touches nothing and returns `false`.
- `releaseIfOwner(key, owner)`: deletes the key only if it is in force and its value is `owner`, and says
  whether it deleted it.

**The owner** is a text `setIfAbsent` saved as the claim's value. The result cache
uses a `randomUUID()` per claim attempt (it already was so): it does not repeat between processes or between
claims of the same process, and it is not a process number or a fixed name.

**What the result cache does** (`result-cache.ts`):

- Whoever wins the claim passes its owner to `leader`, which renews and releases only with it.
- If renewing returns `false`, the claim expired before it managed to renew it. There are two cases
  (since the review):
  - **It is free.** It claims it again with its same owner, with `setIfAbsent` (atomic: if another
    arrives at once, only one wins), notes it (`result_cache.lease_retaken`) and keeps renewing.
    So whoever arrives later waits, instead of computing the same alongside.
  - **Another took it** (that `setIfAbsent` loses). It does not touch it, notes it once
    (`result_cache.lease_lost`) and **keeps computing and saves the result anyway**: the key says
    it is the same query. Each heartbeat looks again, and if the claim is left free (the other
    finished or died) it takes it back. If on finishing it is not its own, releasing returns `false` and touches
    nothing: what is in the cache is another's. Which date what it saves carries is in "Changes from the
    review", point 3.
- If renewing **fails** (adapter error), it is not having lost the claim: it is noted
  (`result_cache.renew_failed`) and the following heartbeat tries again.
- Renewals **do not wait for each other**: one that does not finish does not hold back the following ones. And
  whoever computes **does not wait for them on finishing either** (it changed in another change, ADR 0083): it closes the heartbeat
  and releases, and the renewal left in flight releases by itself what it wins. Since the review they have a cap: with three without response no other is launched until one comes back (ADR 0083,
  "Changes from the review", 2).

## What a cache adapter has to meet (Redis, task 29, and those that come)

The conformance suite (`describeCacheConformance`) tests all this with the in-memory cache and
the Postgres one. A new adapter passes it whole, and besides meets:

1. **Atomic.** Comparing the owner and writing or deleting is a single operation of the service. Never
   read and then write: between the two, another could have taken the claim. In Postgres it is a single
   statement (`update … where key = $ and value = $ and vigente`, and the `delete` likewise); if another
   call changes the row at once, the database makes this one wait until the other finishes and evaluates
   the condition again on the already changed row. In memory there is nothing between comparing and
   writing. **In Redis** it goes as a Lua script, which Redis runs without interruption:
   `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`
   to renew, and the same `if` with `del` to release. A `GET` followed by a `SET` or a `DEL`
   from the client does **not** meet it, nor does `WATCH` if left without retrying.
2. **Expired counts as absent.** Renewing or releasing an expired entry returns `false` and does not
   revive it, even if the service still keeps it (in Postgres the row stays until cleanup; in
   Redis it no longer exists). Otherwise, the adapters would differ precisely on the claim that expired.
3. **Renewal does not change the value**, only the expiry, which counts from now (it does not add to
   the previous one).
4. **Equality by text.** The owner is compared with the value as `setIfAbsent` saved it, that
   is, the JSON text of a string (`"abc"`, with quotes). That is why the owner is only a string:
   there is no key order or numbers to compare. A saved value that is not a string (the
   number 1) is nobody's: `"1"` neither renews nor releases it.
5. **Validates the same as `set`.** Key of 1 to 512 characters without control ones, `ttlMs` a positive integer
   (in `renewIfOwner` it is mandatory) and owner of type text; if not, `validation_failed`.
6. **Returns whether it managed it.** `true` only if it renewed or deleted; `false` without throwing if it was not its own.
   Throwing is left for service failures.

## What is saved and the versions

- **There is no migration and the shape of what is saved does not change.** The claim's value was already a string
  in `cache_entry.value`; only which one changes: before `"renewed"` after the first renewal,
  now always the owner.
- A cache can be emptied without losing data: results that are computed again are saved.
- **An old instance and a new one do not cross** because, by the team's decision of 20-Nov-2026, to upgrade all old instances are stopped first: coexistence between versions on the same database is not
  built. If it happened anyway, the worst case is the one ADR
  0041 accepted: a claim with `"renewed"` (of an old instance) belongs to no new owner,
  so the new one sees `lease_lost`, keeps computing and saves its result; and an old instance
  may renew or delete a new one's claim. In both cases, one query too many, never
  someone else's result, and the claim expires by itself at 15 seconds.

## Assumptions

- **The owner does not repeat.** `randomUUID()` per claim. If it repeated (it does not), two processes
  would believe themselves owners of the same claim and the effect would be the previous one: one query too many.
- **The claim still expires in 15 seconds.** A process stopped longer loses it if another
  took it meanwhile; if it is free when it comes back, it takes it back. In no case does it lose or damage
  another's claim; what happens with its own computation was said above. If what is assumed fails, what
  happens is one query too many, never lost data.

## For the tasks that follow

- **Task 29 (Redis).** It implements `renewIfOwner` and `releaseIfOwner` with Lua scripts as
  said above and runs `describeCacheConformance`. The test of `cache.test.ts` that forces the
  crossing with real connections is Postgres-only, because it leans on that database's row
  lock. In Redis the guarantee is the single script; the suite checks the result, and it is worth
  adding a test with two real clients.
- Whoever uses `setIfAbsent` to claim something (the query queue, another service) uses an owner
  that does not repeat and renews and releases with these two operations, never with `set` and `delete`.
- Whoever saves something in a claim key with `set` or `delete` overwrites the owner without asking: those
  two still exist for entries that are not claims.

## Changes from the review

A review of its own (Fable 5.2, high effort, 2026-11-20), against Postgres 16.16. One
serious finding, fixed with its tests, in another change toward `claude/arreglo-155`. The
contract and the two adapters held up; what changed is in the result cache.

### What held up

- **Truly atomic in Postgres.** The crossing was forced with two groups of connections and the database's
  clock, without a test clock. A claims with a real deadline of 20 to 26 ms. Right at the edge of the
  expiry these go out at once, in rotating order: B claims, A renews, A releases and B renews. There were
  12,000 rounds in three runs. In the two that were counted (8000 rounds), B won 3431 and 3567
  times and A renewed in time 416 and 319, so the edge was stepped on from both sides. There were never two
  owners: in no round did A renew and B claim without A releasing in between, and each time B
  claimed the row was left its own and with its deadline. In 9 and 11 rounds nobody won (B arrived an instant
  before the expiry and A an instant after): it is the right thing, neither believes itself owner.
- **The database's clock decides expiry.** The installation builds the cache without a clock of its own
  (`createCacheFromConfig`), so renewing, releasing and claiming compare against Postgres's
  `now()`. Two instances with different clocks see the claim expire at the same instant.
- **The PR's tests, with the pieces removed one at a time** (19 changes, without leaving them in the repo).
  16 failed: without comparing the owner, without the validity condition, reading and then writing,
  changing the value on renewing or adding to the previous deadline, in each adapter; and in the result
  cache, renewing with `set`, releasing with `delete`, a fixed owner per process and not noting the
  lost claim. The three that survived were of the result cache (keep renewing
  after losing, treating a failure on renewing as a loss and not waiting for renewals before
  releasing); with point 1 none survives anymore.
- **No test was loosened.** That of the fallen process now breaks `renewIfOwner` instead of `set`,
  which is where it renews; what it checks is the same.

### 1. Serious, fixed: if the claim expired and nobody took it, whoever computed abandoned it

The PR stopped renewing as soon as `renewIfOwner` said `false`, also when the claim was
free. Before, the unconditional `set` set it again, so the fix removed something that
worked: in that case, whoever arrived later found the claim free and computed the same
alongside. It is what the issue asks to avoid ("a third one gets in and computes the same again"), now in
the neighboring case. It does not cross or lose data: it is one query too many that did not happen before. Treating it
as serious is the reviewer's judgment, because it is a regression in the very thing the issue fixes.

- **Reproduction.** A claims and its renewals are held back. Its claim expires and nobody
  takes it. A comes back and keeps computing. D arrives. With main's code: D waits and receives A's, one
  computation. With the PR: A notes `lease_lost`, D claims and computes, two computations at once.
- **Fix** (`result-cache.ts`, `leader`). When renewing says `false`, it claims again
  with the same owner, with `setIfAbsent`. If it wins, it stays owner. If it loses, another took it: it does not
  touch it and notes it once. There is nothing between reading and writing: each step is an atomic operation
  of the contract, and if another claims at once only one wins.
- **It is not decided just once.** The PR stopped renewing forever on losing. Now each heartbeat
  asks again: if the other finishes or dies and the claim is left free, it takes it back. So nothing
  depends on how long a step takes.
- **Two late renewals at once.** One takes the claim back and the other sees it occupied, by its
  own owner. Before giving it as another's, it asks again whether it is its own. A first version of
  this fix solved it with one renewal at a time, and was discarded: a renewal that does not
  finish would have held back the following ones and the claim would have expired, which is the same failure.
- **The wait before releasing now matters.** A renewal that finished after releasing
  would see the claim free and take it back, with nobody computing: it would stay set until expiring. It was already
  awaited; it had no test, and now it has one. _(That wait was removed in another change: a renewal
  that never responds left `serve` without returning. See "Changes from another change".)_
- **Tests** (`result-cache.test.ts`, five new). Those that depend on expiry use a
  clock the test moves: the claim expires when the test says, not by real time.
  1. Expired and free: two renewals of A come back late and at once; A takes back with its same
     owner, notes no loss, keeps renewing, and D tries three times, does not win and does not compute. Without
     the fix it fails.
  2. Another took it: A notes it only once even though it keeps looking, and takes it back when the other releases.
  3. A renewal that does not finish does not hold back the following ones.
  4. A renewal that finishes after the computation does not leave the claim set.
  5. A failure on renewing is noted and the following heartbeat renews.

  Fourteen changes to `leader`, one at a time and without leaving them in the repo, make some test fail.

### 2. For whoever writes the Redis adapter (task 29)

The contract can be met in Redis without assuming anything of Postgres or memory. What this
ADR did not say clearly:

- **The clock is the service's.** Expired or in force is decided by Redis's clock (the key's
  deadline), never that of the calling process. In Postgres it is `now()`.
- **What is compared.** `ARGV[1]` is the JSON text of the owner, with its quotes (`"abc"`), which is what
  `setIfAbsent` left saved. `ARGV[2]` is milliseconds.
- **Taking back asks nothing new:** it is `setIfAbsent`, which in Redis is `SET clave valor NX PX plazo`.
- **The suite expires entries with `clock.advance`**, from before this PR (all expiry
  cases, not only the new ones). An adapter that leaves the deadline to Redis has to solve
  how it runs those cases. If for that it saves the expiry next to the value, the script above
  changes: the comparison of the owner and that of validity are done on what is saved, inside the
  same script. What does not change is the rule: a single step, in the service.
- **A claim without a deadline** (`setIfAbsent` without `ttlMs`): renewing it gives it a deadline and releasing it
  deletes it. It was run with both adapters and they do so; the suite does not have that case (list of
  minor ones).

### 3. What was not of this PR: the date of what whoever computes saves

**Note of 27-Dec-2026:** it is already fixed: the direct path dates on starting to compute, like `put`.
What follows describes how it was then.

This ADR said that whoever loses the claim saves their result "just like with `put`". It is not the
same: `put` dates what is saved from when the computation started, and the direct path
(`computeAndStore`) dates it on finishing. Reproduction, with a 60-second policy: A reads the
source at t0 and stops for 100 s; B takes the claim, computes and saves the new one; A comes back and saves
on top what it read at t0, dated after B's. At 156 s from t0 what A read at t0 is delivered from the cache:
a result older than its policy allows.

- It happens **the same with main's code**, and happens **the same without losing any claim** (A alone,
  stopped the same while). The other change neither brings nor worsens it: the cause is dating on finishing.
- It was already noted in ADR 0041 ("The direct path also dates on finishing", bounded by the
  query's time) and is an open question for the team, without an issue: should the direct path
  date on starting, like `put`?
- It was not fixed here. Not saving when the claim was lost would be a patch: whoever computes finds
  out about the loss up to a heartbeat late, it does not cover the case without loss, and leaves the cause.
  The robust way is dating on starting and not saving what already expired, which is what `put` does.

### 4. What is already saved

The shape does not change and there is no conversion. A claim written by the previous version (with the value
`"renewed"`) belongs to no new owner: nobody renews or releases it, and it expires by itself in 15
seconds or less. With the team's decision in another change there are no old instances alive when the
new ones start, so that claim is left orphaned: whoever asks for that same query in those seconds waits
for it to expire (or their own deadline, if shorter) and then computes. Nothing is lost.

## Changes from another change (minor ones of the review)

### Serious, from before: a renewal that never responds left `serve` without returning (point 10)

The review left it unchecked ("it was already so in main"). It was reproduced with a test cache
whose renewal does not respond: `serve` does not return, with the result already computed. It is a wait that
hangs, so it left the queue of minor ones. It is fixed in [ADR 0083](0083-whoever-computes-does-not-wait-for-stuck-renewals.md):
whoever computes does not wait for their renewals; closes the heartbeat and releases, and the one left in flight
releases by itself what it wins, with its owner. It assumes that the claim expires in `leaseMs` if the
response of that renewal never comes back; what is still open (the Postgres pool without a deadline per
operation) is in 0083.

### For task 29 and proposals

- **How an adapter that leaves the deadline to Redis expires** (point 6). The conformance suite expires
  entries with `clock.advance`, also that of claims with an owner (the cases "expires right",
  "expiry edge" and "without a deadline" of this PR included). Redis has no clock the
  test can move. Three ways out, to decide in task 29: (a) that the adapter save the expiry next
  to the value and compare against the test's clock, and run the scripts over that; (b) that the suite
  ask the adapter for an `advance` function (Redis: really waiting with millisecond deadlines, or
  `DEBUG SLEEP`/a simulated clock of the test); (c) a separate expiry suite for
  adapters with a service deadline, with short real deadlines and without checking the exact edge.
  Whichever it is, the edge (an instant before whoever renews wins, at the instant whoever
  claims wins) has to be able to be checked.
- **The event `result_cache.lease_retaken` is a proposal, not asked for.** Whoever
  takes back an expired and free claim notes it. If task 29 wants it
  another way or without it, it is changed without touching the `Cache` contract.
- **Claim without a deadline** (point 5): now it is in the suite (renewing it gives it a deadline; releasing it
  deletes it). A Redis adapter has to meet it: `SET NX` without `PX` and renewing with `PEXPIRE`.

### The tests that did not test what they said (points 1 to 5)

1. "If A releases right when B claims" passed even if `releaseIfOwner` did not compare the owner:
   A received `false` only because its claim was expired. Now it forces the crossing with the row
   lock: A's release is evaluated against B's row, which is in force; the only thing that prevents
   it from deleting it is comparing the owner. The same for renewal.
2. The thirty renewals at once: B was never owner. Now B claims before the burst
   (A's claim expired, with the test's clock), and A's give `false` and B's `true`,
   and the final deadline is B's.
3. The crossing at the expiry edge is in the conformance suite, with both adapters and
   the test's clock: an instant before, whoever renews wins; at the instant, whoever claims; never
   both. The reproduction with the database's clock (12,000 rounds, above) was done by hand and did not
   stay in the repo: it depends on how long the database takes on each step, and such a test is not
   deterministic.
4. The test used `leaseMs: 300` with real time: if B's heartbeats were delayed more
   than 300 ms, a third one claimed and the test failed. Now the test's clock marks the expiry.
5. The claim without a deadline is in the suite.
