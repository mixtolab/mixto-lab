# 0135. The day of a cleanup sum cannot be one already closed

Phase and task: F1

Date: 2026-11-24. Status: in main, not reviewed. Fix (N3), serious finding 2 of boundary F1-3. It
follows [ADR 0116](0116-one-row-per-day-and-no-prewarming-without-a-value.md). It does not touch
sensitive paths.

## The problem

Each cleanup batch added its deletions to the day derived from `now`, the run's start time. A long run,
or a paused process waking up, carries yesterday's time: if another run had closed that day, the sum
recreated it, and the next close wrote a second `query_run.pruned` for the same day and workspace. Also,
the task ignored the abort signal: marked failed, it kept deleting.

## What was decided

1. **A sum's day comes from database time, read inside the batch after taking a lock.** The day is
   `localDay(zona, max(now, clock_timestamp()))`: never earlier than the database's. `now()` is not used
   (it is the transaction's start time, before the lock).
2. **One per-workspace turn taken by both**: the workspace's row in `workspace`, via
   `select ... for no key update` (`lockPruneDays`), taken by the sum (in workspace order, after
   deleting) and by the close (before taking each day). Released at transaction end. Not a
   `pg_advisory_*`: [ADR 0067](0067-first-start-takes-turns.md) forbids them, since a bare number
   belongs to nobody. A row is something the database names. I chose `no key update` over `update`: it
   conflicts only with another sum, close or settings change of the same workspace; inserting history or
   audit (which takes `for key share` on the row) does not wait, nor do different workspaces. Both lock
   rows in workspace order, so no deadlock. So a sum either finished before the close (its total counted
   in the day) or arrives after and sees database time, no longer a closed day. Nothing depends on the
   run finishing before midnight.
3. **The abort signal reaches batches.** `housekeeping` receives the scheduler's signal and
   `pruneQueryRuns` and `closePruneDays` check it before each batch and on opening its transaction:
   marked failed, the task deletes no further batch.
4. A sum arriving when the database is already on another day **goes to the open day** (the database's),
   not lost.

No migration: no closed-day marker is needed, since a sum's day comes from the database and the close
only closes days before its `now`.

## What is assumed, and what happens if it fails

- **The close's `now` is not ahead of the database** (`tick` takes it from the database). Otherwise a
  day closes early and a sum for it opens another row closed separately: two audit rows, no sum lost.
- **The database clock moves forward** (`clock_timestamp()`). If it went backwards, the same happens.
- **Anyone holding the workspace row externally** (a settings change, a database operator) makes that
  workspace's sum or close wait until their transaction ends. Whoever can take that row can already
  write in the workspace. A workspace deleted mid-batch has no row: the sum fails on the foreign key,
  the whole batch (deletion and sum) rolls back and the next hour retries; nothing is lost.
- **Stopping after a batch**: the one in progress finishes (deletion and sum are one transaction); the
  next hour takes the rest.

## Proposals (they were not asked for)

- The `clock` parameter of `pruneQueryRuns`, only so tests can move database time.

## For the tasks that follow

- If another sum or close over `query_run_prune_day` is added, it must take `lockPruneDays`.
- New turns never use `pg_advisory_*` (ADR 0067, `pnpm check:locks`).
- A table or column of "last closed day" per workspace would remove the close's `now` assumption; it
  needs a migration, not done here.
