# 0109. The result cache dates at the start, in one place

Date: 2026-11-22. Status: accepted, reviewed (boundary F1-3). N3, with the team's decision of
22-Nov-2026: **date at the start** (it is written in [ADR 0041](0041-result-cache.md),
"Team decision on the direct path"). It comes from the review of its own. It touches no
sensitive routes: `packages/platform/src/result-cache/` is not on the list. What is marked as a
proposal was not asked for.

## What was happening

The direct path of the cache (`serve`) dated what it saved with the time it finished
computing; `put` (the queue) dated it with the time it started. A computation stopped longer than the
policy left what it read at the start dated as new, and the cache delivered it past its
policy, also on top of what another had saved afterwards.

## Decision

1. **A single dating rule for both paths.** `store` (with `datingOf`) decides the date, whether
   it is saved and how long the entry lives; `put` and `computeAndStore` only call it. The date is that of
   when the computation started (never from the future); what has already passed its policy or the
   installation's lifetime cap is not saved; the entry lives in the adapter what is left from now.
2. **"Start" is just before calling `compute`.** The read of the source happens inside
   `compute`. It is conservative: at most it leaves something newly computed unsaved, it never delivers something
   expired. So there was no need to touch the queue or `query-run*.ts`, which are sensitive routes.
3. **What is `computed` is delivered even if not saved**, with `storedAt` of the start and an `expiresAt`
   that may be in the past. Nobody uses it when the request itself computed it.
4. **`keep` is asked only if what was computed is still valid, and it is measured again afterwards.** The question
   can take up to `operationMs`; without the second measurement, what expired during the question was
   saved with a deadline that no longer belonged to it (my proposal, it was not asked for).

## What is assumed, and what happens if it fails

- **It is assumed that the app's clock does not go back.** If it did, the date of what is saved would be
  that of now (never a future date), and what is saved is valid at most what the policy says from
  there. Nothing is lost or corrupted: at most it is computed again.
- **It is assumed that the time whoever computes takes is before what they read.** If it were taken after
  reading, what is saved would seem newer than it is. It is taken before `compute`, and a
  test fixes it (`storedAt` equal to t0 even if the clock moves forward during the computation).
- ~~**One query extra is accepted:** a long computation that crosses its policy no longer leaves anything in the
  cache, and the next request computes again instead of receiving something old.~~ **Corrected on
  23-Nov-2026 ([ADR 0130](0130-those-waiting-receive-the-result-they-waited-for.md)): it was not
  one query extra, it was one for each request that was waiting, in a queue.** What still holds is
  that the next request, the one that arrives after the computation finished, computes again. Those
  already waiting receive the computation they were waiting for, through a separate delivery that is not an entry of
  the cache.

## What does not change

A computation that finishes within its policy is saved and served, now until `start + policy`
(before, until `end + policy`). It is what the plan asks: F1's cache serves nothing older than
its policy.

## For the tasks that follow

- **Task 31 (serving what is expired, ADR 0041 / plan of F1)** starts from `ServedResult.storedAt`
  of a `computed` result being the start of the computation and that no saved entry exceeds its
  policy: serving what is expired has to be an explicit decision of the caller, not something the
  cache does on its own.
- Whoever adds another path that saves (prewarming, for example) must go through `store`, not
  call `write` directly.
- `put` can still replace a newer entry with an older one of the same key (two
  equal long queries). It never exceeds its policy; if it ever matters, it is solved in
  `store` by comparing dates.
