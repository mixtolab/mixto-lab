# 0135. The day of a cleanup sum cannot be one already closed

Date: 2026-11-24. Status: in main, not reviewed. Fix (N3), serious one 2 of boundary F1-3. It follows
[ADR 0116](0116-one-row-per-day-and-no-prewarming-without-a-value.md). It does not touch sensitive paths.

## The problem

Each cleanup batch added what was deleted to the day that comes out of `now`, the time the run started with. A
long run, or a stopped process that wakes up, brings yesterday's time: if another run had already closed that
day, the sum created it again and the next close wrote a second `query_run.pruned` for the same day and
workspace. Besides, the task did not look at the cut signal: taken as failed, it went on deleting.

## What was decided

1. **The day of a sum comes out of the database time, read inside the batch and after taking a lock.** The day
   is `localDay(zona, max(now, clock_timestamp()))`: never earlier than that of the database. `now()` is not used
   (it is the start time of the transaction, earlier than the lock).
2. **One turn per workspace that both things take**: the workspace row in `workspace`, with
   `select ... for no key update` (`lockPruneDays`), taken by the sum (in workspace order, after deleting) and by
   the close (before taking each day). It is released on finishing the transaction. It is not a `pg_advisory_*`:
   [ADR 0067](0067-first-start-takes-turns.md) forbids them, because a loose number belongs to nobody. The row
   is something the database names. I chose `no key update` and not `update`: it only collides with another sum,
   another close or a change of the settings of the same workspace; inserting history or audit of the workspace
   (which takes `for key share` on the row) does not wait, and two different workspaces do not either. Both take
   the rows in workspace order, so they do not lock each other. That way a sum either already finished before
   the close (and its total enters the day) or arrives afterwards and sees the database time, which is no longer
   that of a closed day. Nothing depends on the run finishing before midnight.
3. **The cut signal reaches the batches.** `housekeeping` receives the scheduler's signal and `pruneQueryRuns`
   and `closePruneDays` look at it before each batch and on opening its transaction: taken as failed, the task
   does not delete another batch.
4. A sum that arrives with the database already on another day **goes to the open day** (that of the database),
   without being lost.

Without a migration: a mark of closed days is not needed, because the day of a sum comes out of the database and
the close only closes days earlier than its `now`.

## What is assumed, and what happens if it fails

- **The close's `now` does not run ahead of the database** (`tick` takes it from the database). If it failed, a
  day closes before time and a sum of that day opens another row that is closed apart: two audit rows, no sum
  lost.
- **The database clock moves forward** (`clock_timestamp()`). If it went back, the same as above happens.
- **Whoever holds the workspace row from outside** (a settings change, whoever operates the database) makes the
  sum or the close of that workspace wait until their transaction finishes. Whoever can take that row can
  already write in the workspace. A workspace deleted in the middle of a batch has no row: the sum fails on the
  foreign key, the batch is undone whole (deletion and sum) and the next hour takes it; nothing is lost.
- **Stopping after the batch**: a batch under way finishes (deletion and sum are one transaction); what is left
  is taken by the next hour.

## Proposals (they were not asked for)

- The `clock` parameter of `pruneQueryRuns`, only so that the tests can move the database time.

## For the tasks that follow

- If another sum or close over `query_run_prune_day` is added, it must take `lockPruneDays`.
- No new turn goes on a `pg_advisory_*` (ADR 0067, `pnpm check:locks`).
- A table or column of "last closed day" per workspace would allow removing the assumption of the close's `now`;
  it requires a migration and was not done here.
