# 0109. The result cache timestamps at the start, in one place

Phase and task: F1

Date: 2026-11-22. Status: accepted, reviewed (boundary F1-3). N3, with the team's decision of
22-Nov-2026: **timestamp at the start** (it is written in [ADR 0041](0041-result-cache.md), "Team
decision on the direct path"). It comes from the review of its own. It touches no sensitive routes:
`packages/platform/src/result-cache/` is not on the list. Anything marked as a proposal was not
requested.

## What was happening

The cache's direct path (`serve`) stamped what it saved with the time computation finished; `put` (the
queue) stamped it with the start time. A computation stalled longer than the policy left data read at
the start stamped as fresh, and the cache served it past its policy, even over results saved later by
others.

## Decision

1. **A single timestamping rule for both paths.** `store` (with `datingOf`) decides the date, whether to
   save and how long the entry lives; `put` and `computeAndStore` just call it. The date is when
   computation started (never in the future); anything already past its policy or the installation's
   lifetime cap is not saved; the entry lives in the adapter for the time remaining from now.
2. **"Start" is just before calling `compute`.** The source read happens inside `compute`. It is
   conservative: at worst something freshly computed goes unsaved, never something expired served. So
   neither the queue nor `query-run*.ts` (sensitive routes) needed changes.
3. **A `computed` result is delivered even if not saved**, with `storedAt` at the start and an
   `expiresAt` that may be in the past. Nobody uses it when the request computed it itself.
4. **`keep` is only asked if the computed result is still valid, and validity is re-measured
   afterwards.** The call can take up to `operationMs`; without the second measurement, something that
   expired during it was saved with a lifetime it no longer had (my proposal, not requested).

## What is assumed, and what happens if it fails

- **It is assumed that the app's clock does not go backwards.** If it did, the saved date would be now
  (never a future date), and the entry would be valid at most for the policy's duration from then.
  Nothing is lost or corrupted: at worst it is recomputed.
- **It is assumed that the timestamp is taken before the data is read.** Taken after reading, saved data
  would look newer than it is. It is taken before `compute`, and a test pins it (`storedAt` equals t0
  even if the clock advances during computation).
- ~~**One extra query is accepted:** a long computation that outlives its policy no longer leaves
  anything in the cache, and the next request recomputes instead of getting something old.~~ **Corrected
  on 23-Nov-2026 ([ADR 0130](0130-those-waiting-receive-the-result-they-waited-for.md)): it was not one
  extra query but one per waiting request, in series.** What still holds is that the next request,
  arriving after the computation finished, recomputes. Those already waiting receive the computation
  they were waiting for, through a separate delivery that is not a cache entry.

## What does not change

A computation finishing within its policy is saved and served, now until `start + policy` (previously
`end + policy`). That is what the plan asks: F1's cache serves nothing older than its policy.

## For the tasks that follow

- **Task 31 (serving what is expired, ADR 0041 / plan of F1)** relies on a `computed` result's
  `ServedResult.storedAt` being the computation's start and on no saved entry exceeding its policy:
  serving expired data must be the caller's explicit decision, not something the cache does on its own.
- Anyone adding another write path (prewarming, say) must go through `store`, not call `write` directly.
- `put` can still replace a newer entry with an older one for the same key (two identical long queries).
  It never exceeds the policy; if it ever matters, fix it in `store` by comparing dates.
