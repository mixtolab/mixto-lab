# 0075. The cache claim has an owner: renew and release only if it is mine

Phase and task: F1

Date: 2026-11-20. Status: accepted, reviewed (see "Changes from the review", at the end). Fix (N3, team
decision 5 in another change). It carries a review of its own at the issue's request: it touches the
result cache and the cache contract. No route of `docs/templates/sensitive-routes.txt` changes. Anything
marked as a proposal was not requested.

## What was happening

The result cache (ADR 0041) claims a query with `setIfAbsent`, and whoever wins renews the claim while
computing and releases it when done. It renewed with an unconditional `set`, which also changed the
claim's value to `"renewed"`, and released with an unconditional `delete`. If process A went more than
15 seconds without renewing, its claim expired and B took it. When it came back, A renewed on top of B's
claim (leaving it in nobody's name) and, when done, deleted it. A third process C then got in and
computed the same thing again. ADR 0041 accepted it ("one query too many, never someone else's result")
because the cache contract had no "renew or delete if it is mine".

## Decision

The `Cache` contract adds two operations. Both compare and write in a single atomic step,
the same as `setIfAbsent`:

- `renewIfOwner(key, owner, { ttlMs })`: if the key exists, is unexpired and its value is `owner`, it
  extends it by `ttlMs` from now, **without changing its value**, and returns `true`. Otherwise it
  touches nothing and returns `false`.
- `releaseIfOwner(key, owner)`: deletes the key only if it is unexpired and its value is `owner`, and
  says whether it deleted it.

**The owner** is a text `setIfAbsent` saved as the claim's value. The result cache uses a `randomUUID()`
per claim attempt (as before): it does not repeat across processes or across claims of the same process,
and it is not a process number or a fixed name.

**What the result cache does** (`result-cache.ts`):

- Whoever wins the claim passes its owner to `leader`, which renews and releases only with it.
- If renewing returns `false`, the claim expired before it could be renewed. There are two cases (since
  the review):
  - **It is free.** It claims it again with the same owner, via `setIfAbsent` (atomic: if another
    arrives at the same moment, only one wins), logs it (`result_cache.lease_retaken`) and keeps
    renewing. So whoever arrives later waits instead of computing the same thing in parallel.
  - **Another took it** (that `setIfAbsent` loses). It does not touch it, logs it once
    (`result_cache.lease_lost`) and **keeps computing and saves the result anyway**: the key says it is
    the same query. Each heartbeat checks again, and if the claim is left free (the other finished or
    died) it takes it back. If it is not its own when done, releasing returns `false` and touches
    nothing: what is in the cache belongs to the other. Which date what it saves carries is in "Changes
    from the review", point 3.
- If renewing **fails** (adapter error), that does not mean the claim was lost: it is logged
  (`result_cache.renew_failed`) and the next heartbeat tries again.
- Renewals **do not wait for each other**: one that does not finish does not hold back the following
  ones. And whoever computes **does not wait for them when done either** (this changed in another
  change, ADR 0083): it stops the heartbeat and releases, and a renewal left in flight releases on its
  own whatever it wins. Since the review they have a cap: with three unanswered, no new one is launched
  until one comes back (ADR 0083, "Changes from the review", 2).

## What a cache adapter has to meet (Redis, task 29, and those that come)

The conformance suite (`describeCacheConformance`) tests all this with the in-memory cache and the
Postgres one. A new adapter must pass all of it and also meet:

1. **Atomic.** Comparing the owner and writing or deleting is a single operation on the service. Never
   read and then write: between the two, another could have taken the claim. In Postgres it is a single
   statement (`update … where key = $ and value = $ and vigente`, and the `delete` likewise); if another
   call changes the row at the same time, the database makes this one wait until the other finishes and
   re-evaluates the condition on the updated row. In memory nothing happens between comparing and
   writing. **In Redis** it is a Lua script, which Redis runs without interruption:
   `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`
   to renew, and the same `if` with `del` to release. A `GET` followed by a `SET` or a `DEL` from the
   client does **not** meet it, nor does `WATCH` without retrying.
2. **Expired counts as absent.** Renewing or releasing an expired entry returns `false` and does not
   revive it, even if the service still holds it (in Postgres the row stays until cleanup; in Redis it
   no longer exists). Otherwise, the adapters would differ precisely on the expired claim.
3. **Renewal does not change the value**, only the expiry, which counts from now (it does not add to the
   previous one).
4. **Equality by text.** The owner is compared with the value as `setIfAbsent` saved it, that is, the
   JSON text of a string (`"abc"`, with quotes). That is why the owner is only a string: there is no key
   order or numbers to compare. A saved value that is not a string (the number 1) belongs to nobody:
   `"1"` neither renews nor releases it.
5. **Validates the same as `set`.** Key of 1 to 512 characters without control ones, `ttlMs` a positive integer
   (in `renewIfOwner` it is mandatory) and owner of type text; if not, `validation_failed`.
6. **Returns whether it succeeded.** `true` only if it renewed or deleted; `false` without throwing if
   it was not its own. Throwing is left for service failures.

## What is saved, and versions

- **There is no migration and the shape of what is saved does not change.** The claim's value was
  already a string in `cache_entry.value`; only which string changes: previously `"renewed"` after the
  first renewal, now always the owner.
- A cache can be emptied without losing data: what it holds are results that can be recomputed.
- **An old instance and a new one do not overlap** because, by the team's decision of 20-Nov-2026, all
  old instances are stopped before upgrading: coexistence between versions on the same database is not
  built. If it happened anyway, the worst case is the one ADR 0041 accepted: a claim with `"renewed"`
  (of an old instance) belongs to no new owner, so the new one sees `lease_lost`, keeps computing and
  saves its result; and an old instance may renew or delete a new one's claim. In both cases, one query
  too many, never someone else's result, and the claim expires on its own after 15 seconds.

## Assumptions

- **The owner does not repeat.** `randomUUID()` per claim. If it repeated (it does not), two processes
  would both believe they own the same claim and the effect would be as before: one query too many.
- **The claim still expires in 15 seconds.** A process paused longer loses it if another took it
  meanwhile; if it is free when it comes back, it takes it back. In no case does it lose or damage
  another's claim; what happens to its own computation was described above. If the assumption fails, the
  result is one query too many, never lost data.

## For the tasks that follow

- **Task 29 (Redis).** It implements `renewIfOwner` and `releaseIfOwner` with Lua scripts as described
  above and runs `describeCacheConformance`. The `cache.test.ts` test that forces the race with real
  connections is Postgres-only, because it relies on that database's row lock. In Redis the guarantee is
  the single script; the suite checks the result, and adding a test with two real clients is worthwhile.
- Whoever uses `setIfAbsent` to claim something (the query queue, another service) uses an owner
  that does not repeat and renews and releases with these two operations, never with `set` and `delete`.
- Anything that writes a claim key with `set` or `delete` overwrites the owner without asking: those two
  still exist for entries that are not claims.

## Changes from the review

A review of its own (Fable 5.2, high effort, 2026-11-20), against Postgres 16.16. One serious finding,
fixed with its tests, in another change into `claude/arreglo-155`. The contract and the two adapters
held up; what changed is in the result cache.

### What held up

- **Truly atomic in Postgres.** The race was forced with two groups of connections and the database's
  clock, without a test clock. A claims with a real deadline of 20 to 26 ms. Right at the edge of expiry
  these are sent at once, in rotating order: B claims, A renews, A releases and B renews. There were
  12,000 rounds in three runs. In the two that were counted (8000 rounds), B won 3431 and 3567 times and
  A renewed in time 416 and 319 times, so the edge was hit from both sides. There were never two owners:
  in no round did A renew and B claim without A releasing in between, and each time B claimed, the row
  was left as its own with its deadline. In 9 and 11 rounds nobody won (B arrived an instant before
  expiry and A an instant after): that is correct, neither believes it is the owner.
- **The database's clock decides expiry.** The installation builds the cache without a clock of its own
  (`createCacheFromConfig`), so renewing, releasing and claiming compare against Postgres's `now()`. Two
  instances with different clocks see the claim expire at the same instant.
- **The PR's tests, with pieces removed one at a time** (19 changes, none left in the repo). 16 failed:
  without comparing the owner, without the expiry condition, reading and then writing, changing the
  value on renewal or adding to the previous deadline, in each adapter; and in the result cache,
  renewing with `set`, releasing with `delete`, a fixed owner per process and not logging the lost
  claim. The three that survived were in the result cache (keep renewing after losing, treating a
  renewal failure as a loss and not waiting for renewals before releasing); with point 1 none survives
  any more.
- **No test was loosened.** The dead-process test now breaks `renewIfOwner` instead of `set`, which is
  where renewal happens; what it checks is the same.

### 1. Serious, fixed: if the claim expired and nobody took it, whoever computed abandoned it

The PR stopped renewing as soon as `renewIfOwner` said `false`, even when the claim was free. Previously
the unconditional `set` re-established it, so the fix removed something that worked: in that case,
whoever arrived later found the claim free and computed the same thing in parallel. That is what the
issue asks to avoid ("a third one gets in and computes the same again"), now in the neighboring case. It
does not mix up or lose data: it is one query too many that did not happen before. Treating it as
serious is the reviewer's judgment, because it is a regression in the very thing the issue fixes.

- **Reproduction.** A claims and its renewals are held back. Its claim expires and nobody takes it. A
  comes back and keeps computing. D arrives. With main's code: D waits and receives A's result, one
  computation. With the PR: A logs `lease_lost`, D claims and computes, two computations at once.
- **Fix** (`result-cache.ts`, `leader`). When renewing says `false`, it claims again with the same
  owner, with `setIfAbsent`. If it wins, it remains owner. If it loses, another took it: it leaves it
  alone and logs it once. There is no gap between reading and writing: each step is an atomic operation
  of the contract, and if another claims at the same time only one wins.
- **It is not decided just once.** The PR stopped renewing for good after losing. Now each heartbeat
  asks again: if the other finishes or dies and the claim is left free, it takes it back. So nothing
  depends on how long any step takes.
- **Two late renewals at once.** One takes the claim back and the other sees it occupied, by its own
  owner. Before treating it as someone else's, it checks again whether it is its own. A first version of
  this fix solved it with one renewal at a time, and was rejected: a renewal that never finishes would
  have held back the following ones and the claim would have expired, which is the same failure.
- **The wait before releasing now matters.** A renewal that finished after the release would see the
  claim free and take it back, with nobody computing: it would stay held until it expired. It was
  already awaited; it had no test, and now it has one. _(That wait was removed in another change: a
  renewal that never responded left `serve` without returning. See "Changes from another change".)_
- **Tests** (`result-cache.test.ts`, five new). Those that depend on expiry use a clock the test
  advances: the claim expires when the test says, not in real time.
  1. Expired and free: two of A's renewals come back late and at once; A takes it back with the same
     owner, logs no loss, keeps renewing, and D tries three times, does not win and does not compute.
     Without the fix it fails.
  2. Another took it: A logs it only once even though it keeps checking, and takes it back when the
     other releases.
  3. A renewal that never finishes does not hold back the following ones.
  4. A renewal that finishes after the computation does not leave the claim held.
  5. A renewal failure is logged and the next heartbeat renews.

  Fourteen changes to `leader`, one at a time and none left in the repo, each make some test fail.

### 2. For whoever writes the Redis adapter (task 29)

The contract can be met in Redis without assuming anything from Postgres or memory. What this ADR did
not say clearly:

- **The clock is the service's.** Whether it has expired is decided by Redis's clock (the key's TTL),
  never the calling process's. In Postgres it is `now()`.
- **What is compared.** `ARGV[1]` is the JSON text of the owner, with its quotes (`"abc"`), which is what
  `setIfAbsent` left saved. `ARGV[2]` is milliseconds.
- **Taking it back requires nothing new:** it is `setIfAbsent`, which in Redis is
  `SET clave valor NX PX plazo`.
- **The suite expires entries with `clock.advance`**, since before this PR (all expiry cases, not only
  the new ones). An adapter that leaves expiry to Redis has to work out how to run those cases. If to do
  so it stores the expiry next to the value, the script above changes: the owner comparison and the
  expiry check are done on the stored data, inside the same script. What does not change is the rule: a
  single step, on the service.
- **A claim without a deadline** (`setIfAbsent` without `ttlMs`): renewing it gives it a deadline and
  releasing it deletes it. It was run with both adapters and they do so; the suite does not have that
  case (list of minor ones).

### 3. Not part of this PR: the date of what the computing process saves

**Note of 27-Dec-2026:** this is now fixed: the direct path dates from when computing starts, like
`put`. What follows describes how it was then.

This ADR said that whoever loses the claim saves their result "just like with `put`". It is not the
same: `put` dates what is saved from when the computation started, while the direct path
(`computeAndStore`) dates it when it finishes. Reproduction, with a 60-second policy: A reads the source
at t0 and pauses for 100 s; B takes the claim, computes and saves the new result; A comes back and saves
on top what it read at t0, dated after B's. At 156 s after t0 what A read at t0 is served from the
cache: a result older than its policy allows.

- It happens **just the same with main's code**, and **just the same without losing any claim** (A
  alone, paused for the same time). The other change neither introduces nor worsens it: the cause is
  dating on finish.
- It was already noted in ADR 0041 ("The direct path also dates on finishing", bounded by the
  query's duration) and is an open question for the team, with no issue: should the direct path
  date from the start, like `put`?
- It was not fixed here. Not saving when the claim was lost would be a patch: whoever computes learns of
  the loss up to a heartbeat late, it does not cover the case without loss, and it leaves the cause. The
  robust way is to date from the start and not save what has already expired, which is what `put` does.

### 4. What is already saved

The shape does not change and there is no conversion. A claim written by the previous version (with the
value `"renewed"`) belongs to no new owner: nobody renews or releases it, and it expires on its own in
15 seconds or less. Given the team's decision in another change there are no old instances alive when
the new ones start, so that claim is orphaned: whoever asks for the same query during those seconds
waits for it to expire (or for their own deadline, if shorter) and then computes. Nothing is lost.

## Changes from another change (minor ones of the review)

### Serious, preexisting: a renewal that never responded left `serve` without returning (point 10)

The review left it unchecked ("it was already so in main"). It was reproduced with a test cache whose
renewal does not respond: `serve` does not return, even with the result already computed. It is a
hanging wait, so it was moved out of the minor ones. It is fixed in [ADR
0083](0083-whoever-computes-does-not-wait-for-stuck-renewals.md): whoever computes does not wait for
their renewals; it stops the heartbeat and releases, and a renewal left in flight releases on its own,
with its owner, whatever it wins. It assumes that the claim expires within `leaseMs` if that renewal's
response never comes back; what is still open (the Postgres pool with no per-operation deadline) is
in 0083.

### For task 29 and proposals

- **How an adapter that leaves expiry to Redis expires entries** (point 6). The conformance suite
  expires entries with `clock.advance`, also that of claims with an owner (the cases "expires right",
  "expiry edge" and "without a deadline" of this PR included). Redis has no clock the test can move.
  Three options, to be decided in task 29: (a) the adapter saves the expiry next to the value, compares
  it against the test clock and runs the scripts on that; (b) the suite asks the adapter for an
  `advance` function (Redis: really waiting with millisecond deadlines, or `DEBUG SLEEP`/a simulated
  test clock); (c) a separate expiry suite for adapters with service-side expiry, with short real
  deadlines and without checking the exact edge. Whichever it is, it must be possible to check the edge
  (an instant before, whoever renews wins; at the instant, whoever claims wins).
- **The `result_cache.lease_retaken` event is a proposal, not requested.** Whoever takes back an
  expired, free claim logs it. If task 29 wants it another way or without it, it can be changed without
  touching the `Cache` contract.
- **Claim without a deadline** (point 5): it is now in the suite (renewing it gives it a deadline;
  releasing it deletes it). A Redis adapter has to meet it: `SET NX` without `PX` and renewing with
  `PEXPIRE`.

### The tests that did not test what they said (points 1 to 5)

1. "If A releases right when B claims" passed even if `releaseIfOwner` did not compare the owner: A got
   `false` only because its claim had expired. Now it forces the race with the row lock: A's release is
   evaluated against B's row, which is unexpired; the only thing preventing it from deleting it is the
   owner comparison. The same for renewal.
2. The thirty simultaneous renewals: B was never owner. Now B claims before the burst (A's claim having
   expired, with the test clock), A's return `false` and B's `true`, and the final deadline is B's.
3. The race at the expiry edge is in the conformance suite, with both adapters and the test clock: an
   instant before, whoever renews wins; at the instant, whoever claims; never both. The reproduction
   with the database clock (12,000 rounds, above) was done by hand and is not in the repo: it depends on
   how long the database takes on each step, and such a test is not deterministic.
4. The test used `leaseMs: 300` with real time: if B's heartbeats were delayed more
   than 300 ms, a third claimant got in and the test failed. Now the test clock determines expiry.
5. The claim without a deadline is in the suite.
