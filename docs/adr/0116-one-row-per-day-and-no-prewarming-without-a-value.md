# 0116. Cleanup audit: one row per day; and no prewarming without a value

Phase and task: F1

Date: 2026-11-23. Status: accepted, reviewed (boundary F1-3). Fix, points 1 and 3 (team decision of
22-Nov-2026; point 2 is closed by another change and needs no code here). N3, boundary F1-3. One new
migration (0035). No new variables or dependencies, and no sensitive route touched. Anything marked as a
proposal was not requested.

## What was happening

1. The hourly cleanup (ADR 0043) left one `query_run.pruned` row per space **per batch** that deleted
   something. With history caught up, an active space spends all 24 hours deleting what expires each
   hour: 24 rows per day per space, and up to 20 more in a backlog hour. Auditors read a list of "312
   deleted", "298 deleted"...
2. Prewarming (ADR 0043) runs with the default values of the published version. A mandatory parameter
   with no default made every attempt fail, every 15 minutes forever: one failed history run per
   attempt, for a dataset that would never work. The screen allowed turning it on.

## Decision

### Point 1: one row per day and per space

**What a day is.** The calendar date in the space's time zone (`workspace.timezone`, already
configuration; nothing hard-coded), computed with `Intl` from the task's `now` (database time when
called by `tick`). It is the same date engine that validates the zone on save (space settings and first
start, `isTimeZone`) and that the query engine uses for relative dates, so zones saved by the app are
always recognized (not so for direct database writes: see below). A test compares `localDay` with
`calendarDateIn` of `@mixto/query` in six zones and six instants. The function is duplicated (ten lines)
rather than imported, so `platform` does not depend on the query engine and its `package.json` and
`pnpm-lock.yaml` do not change.

**A zone `Intl` rejects does not stop other spaces' retention.** The app validates zones on save, but a
direct database write can leave a bad one. Postgres is not consulted (`at time zone`): validation is
`Intl`'s, and Postgres may read a name `Intl` accepts differently (an offset like `+03:00` flips sign).
If day computation threw inside a batch transaction, the batch would roll back and, since it selects
`order by id limit 5000`, the next hour would take the same rows: cleanup of **all** spaces would stall.
Therefore:

- `pruneQueryRuns` excludes **from each batch's selection** the spaces whose zone `Intl` rejects
  (`workspace_id not in (...)`, computed inside the batch). Skipping them after selection does not work:
  their rows would fill the batch. Their rows **are not deleted**: nothing is lost, and other spaces
  proceed.
- `closePruneDays` skips that space's days (their totals stay in `query_run_prune_day`) and closes the
  others'.
- **It is reported**, not silent: `jobs.housekeeping.workspace_skipped` in the log, with the step
  (`query_run.prune` or `query_run.close_days`), the reason (`invalid_timezone`), the count and, for the
  first 50, their id and saved zone. Once per call, not per batch. It is not part of the cleanup result
  (`HousekeepingResult`): adding a field changed a main test that compares it whole.
- No substitute zone is chosen (UTC, the database's): it waits to be fixed. Once fixed, the next cleanup
  deletes the backlog and closing writes its days.
- Assumption: the zone does not turn invalid _between_ reading spaces and deleting within the same
  transaction. If it did, that batch fails visibly and the next excludes it.

**How a single row is guaranteed.** The audit is insert-only (migration 0001), so the day's row cannot
accumulate. Another table accumulates, `query_run_prune_day` (`workspace_id`, `day`, `runs`, `first_at`,
`last_at`, `last_older_than`, `retention_days`; primary key `(workspace_id, day)`):

- **Adding.** Each cleanup batch deletes from `query_run` and adds to its space's day with
  `insert ... on conflict (workspace_id, day) do update set runs = runs + excluded.runs`, **in the same
  transaction as the delete**. The database does the sum, not a read-then-write: two concurrent cleanups
  both add. If the batch rolls back, so does the sum. Batches take rows with `for update skip locked` in
  `id` order, and sums are applied in space order: two concurrent cleanups split the rows without
  waiting or deadlocking.
- **Closing.** Each cleanup, after deleting, `closePruneDays` opens **one** transaction: it reads
  pending days, and for each one before today (in the space's zone) does
  `delete from query_run_prune_day where (workspace_id, day) = ... returning *` and writes the day's
  `query_run.pruned` from the returned row. The `delete ... returning` claims the day: a second instance
  waits for the row, no longer finds it and writes nothing. If the process dies halfway, the transaction
  rolls back: the day is neither lost (its total stays) nor written twice. Days are read in a fixed
  order so two concurrent closes do not deadlock.
- **The day's row** carries, with no author (the task did it): `day`, `runs` (the day's total),
  `firstAt` and `lastAt` (first and last cleanup that deleted something that day), `olderThan` (the last
  one's cutoff) and `retentionDays` (the last one's). The database sets its time (`at`) on close.

**Cost, stated openly.** A day's row appears after the day ends, between the space's midnight and the
next cleanup (up to an hour later). Previously it appeared at delete time. If the task does not run for
several days, it closes them all at once, one row each.

**A day with nothing deleted leaves no row** (there is no `query_run_prune_day` row; before, an empty
hour left none either).

**A mid-day zone change loses no counts.** Each count stays on the calendar day in effect **when
deleted**, and a day closes with what it has. At worst, moving the zone westward makes the same calendar
day appear in two audit rows (one for deletions under the old zone, one after), never a lost or repeated
count. A test changes the zone between two cleanups and checks the rows add up to what was deleted.

**Existing rows are untouched.** No data migration or deletion: the earlier `query_run.pruned` rows (one
per hour, `{ runs, olderThan, retentionDays }` without `day`) stay as they are. The migration only
creates the table. New rows carry `day`, and the audit screen (which shows action and detail verbatim)
reads them the same.

### Point 3: no prewarming with a mandatory parameter lacking a value

**What "without a value" means.** The engine decides, not a copy of its rule: `parametersWithoutValue`
(`apps/web/src/server/prewarm-rule.ts`) resolves each mandatory parameter of the published version with
`resolveParameters`, with no caller values (as prewarming runs), and counts the `required` problem. A
null default, an empty list or whatever the engine currently treats as "no value" counts just as in a
real run. Parameters are resolved one at a time: the engine's problem list is capped (20) and the rule
does not inherit that. Other problems with a default (out of range, say) **are not decided by this
rule**: they still fail at run time, as today (see "What remains open").

**Where it lives: on the server, in one place.** `checkPrewarm` reads the current published version and
returns what is missing. All three prewarming paths use it:

1. **Turning it on** (`setDatasetPrewarm`, also when another person takes over an enabled one): if any
   is missing, `validation_failed` with reason `prewarm_needs_values` and `details.parameters` (the
   names). Nothing changes and no row is written. Checked inside the transaction already holding the
   dataset lock. Turning it off is always possible. With no published version it turns on as today:
   there is nothing to check, and the task will check once there is one.
2. **The task that prewarms** (`prewarm.ts`): before calling the engine it applies the same rule to the
   **current** published version. If something is missing: no query, no history run, counted as
   `skipped` and rechecked in 10 minutes. This covers what was enabled before this rule and what stops
   complying when its **parameters change**: publishing another version, restoring an old one or editing
   the database. Publishing is not blocked (not checked on publish): the only effect is that prewarming
   does not run until the published version complies.
3. **The cache card** (`GET .../cache`): `prewarm.blocked` returns the names, and `active` stays false
   while any is missing (before, it only reflected whether the enabler could still edit).

The engine (`query-run.ts`) is untouched: the task is its only caller with origin `prewarm`.

**Already-enabled datasets that do not comply (or stop complying) stay enabled but inert.** They are
neither turned off automatically nor migrated. Turning them off would need an audit author (there is no
system actor, ADR 0006) and would erase the enabler's decision; leaving them inert loses nothing, the
screen says so, and publishing a version with defaults resumes prewarming automatically.

**The log warning.** Every round examines the dataset, but `query.prewarm.skipped` (with
`reason: "needs_values"` and the names) is logged **once per published version** per process: the task
remembers warned `dataset:version` pairs (up to 10,000; past that it forgets them all, so at most one
warning per version repeats and memory stays bounded). After a restart it logs again, once per version.
A new non-compliant version warns once again.

**The screen.** In the Prewarming block of the Cache tab: if a value is missing, the checkbox is
disabled (if already on, it can be turned off) and a warning names the parameters: "Para precalentar,
cada parámetro obligatorio necesita un valor por defecto en la versión publicada. Falta en: a, b." or,
if already on, "Está encendido, pero no se está precalentando...". The texts use the keys
`datasets.cache.policy.prewarm.needsValues` and `.blocked` and the reason `prewarm_needs_values`, in es
and en. The rule does not depend on the screen: the server rejects the same if the route is called
directly (the agent, a script).

## What is assumed, and what happens if it fails

- **Two concurrent cleanups** split the rows (`skip locked`) and both add to the same day. If
  `skip locked` failed (it does not in Postgres), one batch would wait for the other: slower, same
  result.
- **The clock** deciding the day is the database's (the one `tick` passes). If an instance called
  `housekeeping` with another time, the day would derive from it: at worst a day closes earlier or later
  than expected, losing no counts.
- **The zone is valid.** If not, that space is skipped and reported (above); others proceed.
- **Publishing right after enabling.** Between the check on enabling and publishing a version that
  breaks the rule there is a moment of enabled non-compliance: the task covers it (next round). No data
  is at stake.
- **The warning memory** is lost on restart: at most the warning repeats, once per version.

> **Note (24-Nov-2026):** "The clock" above is superseded: a count's day now comes from the database
> time read inside the batch under a lock that closing also takes, and the task honors the stop signal.
> Current assumptions are in [ADR 0135](0135-the-day-of-a-sum-is-not-a-closed-one.md).

## Proposals (not requested)

- Accumulating in `query_run_prune_day` and closing when the day ends (the decision asked for one row
  per day without saying how; an insert-only audit requires closing the day to write it with its total).
- Non-compliant enabled datasets staying enabled and inert.
- A 10-minute wait for a dataset without values, and the warning once per version.
- `localDay` repeated in `platform` instead of importing the query engine.
- The card's `active` becoming false when a default is missing.

## Changes to tests already in main

The PR lists each one. In short: `retention-and-audit.test.ts` (four tests expected the row as soon as
cleanup runs: it now appears when the day closes), `cache-operations.test.ts` (the card includes
`blocked`), `dataset-client.test.ts` (its sample card includes `blocked`) and `schema.test.ts` (one more
table and migration).

## For the tasks that follow

- **Audit consumers** (a security screen, another change, an export) must know `query_run.pruned` has
  two shapes: the old hourly one without `day`, and the new daily one with `day`, `firstAt` and
  `lastAt`. Old rows are not migrated.
- **A default failing its own validation** (out of range, a minimum date) still fails every prewarming
  attempt. The same rule (`resolveParameters` over defaults) would cover it with a one-line change to
  `parametersWithoutValue`; whether it counts as "no value" remains to be decided.
- **Another task that computes through the queue with the default values** (F4's scheduled refreshes)
  must use `checkPrewarm`, not copy the rule.
- **Another daily or per-batch audit action** can follow the same pattern (a per-day totals table,
  closed with `delete ... returning` in a transaction).
- **`pruneQueryRuns` changed signature**: it now receives the task time and retention, not the cutoff.

## How it is tested

See the PR: each rule has a test and was deliberately broken to check it goes red.

## Note of 27-Nov-2026: core's reader reads the day (ADR 0187)

`localDay` no longer duplicates `@mixto/query`'s function: it reads the day with `@mixto/core`'s
`zoneClock`, the same reader used by `calendarDateIn` and zone validation (`isTimeZone`). `platform`
still does not depend on `query`. A zone that does not exist is now an `AppError` with
`invalid_timezone`, and an instant outside the years 0001 to 9999, `date_out_of_range`; the caller still
skips the space on either.
