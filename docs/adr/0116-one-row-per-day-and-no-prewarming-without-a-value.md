# 0116. Cleanup audit: one row per day; and prewarming does not run without a value

Date: 2026-11-23. Status: accepted, reviewed (boundary F1-3). Fix, points 1 and 3 (team's
decision of 22-Nov-2026; point 2 is closed with another change and asks for no code here). N3, boundary F1-3.
A new migration (0035). No new variables, no new dependencies and without touching a sensitive
route. What is marked as a proposal was not asked for.

## What was happening

1. The hourly cleanup (ADR 0043) left one `query_run.pruned` row per space **on each batch**
   that deleted something. With the history up to date, a space with activity spends the 24 hours deleting what
   expires each hour: 24 rows per day and per space, and up to 20 more in an hour with a backlog.
   Whoever audits read a list of "312 were deleted", "298 were deleted"...
2. Prewarming (ADR 0043) runs with the default values of the published version. A
   mandatory parameter without a default value made every attempt fail, every 15 minutes
   forever: a failed run in the history for each attempt, of a dataset that was never going to
   work. The screen let it be turned on.

## Decision

### Point 1: one row per day and per space

**What a day is.** The calendar date in the space's time zone (`workspace.timezone`, which
is already configuration; nothing is fixed in the code), calculated with `Intl` over the task's `now` (the
database's time when `tick` calls it). It is the same date engine that validates the zone when it is saved (space settings and
first start, `isTimeZone`) and that the query engine uses for its relative dates, so the
zone the app saves is always recognized (not so a direct write to the database: see below). A test compares `localDay` with
`calendarDateIn` of `@mixto/query` in six zones and six instants. The function is repeated (ten lines)
instead of importing it so that `platform` does not depend on the query engine and does not change its
`package.json` or `pnpm-lock.yaml`.

**A zone `Intl` does not accept does not stop the retention of the others.** The app validates the zone when
saving it, but a direct write to the database can leave a bad one. Postgres is not asked about the zone
(`at time zone`): the validation is `Intl`'s, and Postgres can understand differently a name
that `Intl` accepts (an offset like `+03:00` inverts the sign). If the day calculation threw inside
a batch's transaction, the batch would be rolled back and, since it chooses `order by id limit 5000`, the next
hour would take the same rows: the cleanup of **all** spaces would be stopped. That is why:

- `pruneQueryRuns` leaves **out of the selection** of each batch the spaces whose zone `Intl` does not
  accept (`workspace_id not in (...)`, calculated inside the batch). Skipping them after choosing does not
  work: their rows would fill the batch. Their rows **are not deleted**: nothing is lost, and the other
  spaces go on.
- `closePruneDays` skips that space's days (their sum stays in `query_run_prune_day`) and closes
  those of the others.
- **It is reported**, not silently: `jobs.housekeeping.workspace_skipped` in the log, with the step
  (`query_run.prune` or `query_run.close_days`), the reason (`invalid_timezone`), how many there are and, of
  the first 50, their id and their saved zone. It comes out once per call, not on each batch. It does not go in the
  cleanup's result (`HousekeepingResult`): adding a field to it changed a test of main that
  compares it whole.
- No other zone is chosen for it (UTC, the database's): it is waited for to be corrected. On correcting it, the
  next cleanup deletes what was left and the closing writes its days.
- What is assumed: that the zone does not change to a bad one _between_ reading the spaces and deleting, within
  the same transaction. If it happened, that batch fails visibly and the next one already leaves it out.

**How a single row is guaranteed.** The audit is insert-only (migration 0001), so the day's row
cannot keep adding up. What adds up is another table, `query_run_prune_day`
(`workspace_id`, `day`, `runs`, `first_at`, `last_at`, `last_older_than`, `retention_days`; primary
key `(workspace_id, day)`):

- **Adding.** Each batch of the cleanup deletes from `query_run` and adds to its space's day with
  `insert ... on conflict (workspace_id, day) do update set runs = runs + excluded.runs`, **in the
  same transaction as the delete**. The sum is done by the database, not by a count read before writing: two
  cleanups at once both add. If the batch is rolled back, the sum too. The batches take their rows
  with `for update skip locked` in `id` order, and the sums are done in space order: two
  cleanups at once share the rows without waiting for or locking each other.
- **Closing.** On each cleanup, after deleting, `closePruneDays` opens **one** transaction: it reads the
  pending days, and for each one before today (in the space's zone) does
  `delete from query_run_prune_day where (workspace_id, day) = ... returning *` and writes with that
  returned row the day's `query_run.pruned`. The `delete ... returning` is what takes the day: the second
  instance to arrive waits for the row and no longer finds it, so it writes nothing. If the process dies
  halfway, the transaction is rolled back entirely: the day is not lost (its sum stays) nor is it written
  twice. They are read in a fixed order so that two closings at once do not lock each other.
- **The day's row** carries, without an author (the task did it): `day`, `runs` (the day's sum), `firstAt` and
  `lastAt` (the first and last cleanup that deleted something that day), `olderThan` (the cut of the
  last one) and `retentionDays` (that of the last one). The database sets its time (`at`) on closing.

**Cost, in plain view.** A day's row appears when the day ends, that is, between the space's midnight
and the next cleanup (up to an hour later). Before, it appeared at the time of the delete.
If the task does not run for several days, it closes them all together, each with its row.

**A day on which the cleanup deleted nothing leaves no row** (there is no row in `query_run_prune_day`; before
there was none either in an hour with nothing).

**If the space changes zone mid-day, no sum is lost.** Each sum stays on the calendar day
that applied **when it was deleted**, and a day closes with what it has. The worst case is
that, on moving the zone westward, the same calendar day comes out in two audit rows (one
with what was deleted with the previous zone and another with that of after), never a sum lost or repeated. A
test changes the zone between two cleanups and checks that the sum of the rows is what was deleted.

**The rows that already exist are not touched.** Neither data migration nor deletion: the `query_run.pruned`
from before (one per hour, with `{ runs, olderThan, retentionDays }` and without `day`) stay as they are. The
migration only creates the table. The new rows carry `day`, and the audit screen (which shows
the action and the detail as they are) reads them the same.

### Point 3: a mandatory parameter without a value is not prewarmed

**What "without a value" is.** The engine decides it, not a copy of its rule: `parametersWithoutValue`
(`apps/web/src/server/prewarm-rule.ts`) resolves each mandatory parameter of the published version
with `resolveParameters`, without the asker's values (as prewarming runs), and counts the
`required` problem. A null default value, an empty list or whatever the engine treats today as "without
value" counts the same as in a real run. It is resolved one parameter at a time: the engine's list of
problems has a cap (20) and the rule does not inherit it. The other problems of a default
value (one outside its range, for example) **are not decided by this rule**: they keep failing in the
run, as today (see "What remains open").

**Where it lives: on the server, in a single place.** `checkPrewarm` reads today's published version and
returns what is missing. The three paths that ask to prewarm use it:

1. **Turning it on** (`setDatasetPrewarm`, also when another person takes it over on an enabled one): if any
   is missing, `validation_failed` with reason `prewarm_needs_values` and `details.parameters` (the
   names). It changes nothing and leaves no row. It is checked inside the transaction that already holds the dataset's
   lock. Turning it off is always possible. Without a published version it is turned on as today: there is nothing to check, and
   the task will check it when there is one.
2. **The task that prewarms** (`prewarm.ts`): before calling the engine it checks the same rule on the
   published version **of today**. If something is missing, there is no query, there is no run in the history, it is
   counted as `skipped` and checked again in 10 minutes. This covers what was already enabled
   before this rule and what stops complying on **changing its parameters**: publishing another version,
   restoring an old one or touching the database. Publishing is not blocked (it is not checked on publishing): the only thing that
   changes is that prewarming does not run until the published version complies.
3. **The cache card** (`GET .../cache`): `prewarm.blocked` brings the names, and `active` stays
   false while any is missing (before it only said whether whoever turned it on could still edit).

The engine (`query-run.ts`) is not touched: the task is its only caller with origin `prewarm`.

**What was already enabled and does not comply (or stops complying): it stays enabled but inert.** It is not
turned off on its own or migrated. Turning it off would require an author for the audit (there is no system actor,
ADR 0006) and would erase the decision of whoever turned it on; leaving it inert loses nothing, the screen says
so and, when a version with default values is published, it goes back to prewarming on its own.

**The log warning.** Each round looks at the dataset, but `query.prewarm.skipped` (with
`reason: "needs_values"` and the names) comes out **once per published version** and per process: the task
remembers the `dataset:version` already warned (up to 10,000; past the cap it forgets them all, so at most
one warning per version is repeated, and memory does not grow without end). After a restart it comes out again, one per
version. A new version that still does not comply warns again, once.

**The screen.** In the Prewarming block of the Cache tab: if some value is missing, the checkbox is
disabled (if it was already enabled it can be turned off) and a warning says which parameters: "Para precalentar,
cada parámetro obligatorio necesita un valor por defecto en la versión publicada. Falta en: a, b." or,
if it was already enabled, "Está encendido, pero no se está precalentando...". The texts go through the
keys `datasets.cache.policy.prewarm.needsValues` and `.blocked` and the reason `prewarm_needs_values`,
in es and en. The rule does not depend on the screen: the server rejects the same if someone calls the route
(the agent, a script).

## What is assumed, and what happens if it fails

- **Two cleanups at once** share the rows (`skip locked`) and both add to the same day. If
  `skip locked` fails (it does not in Postgres), one batch waits for the other: slower, not different.
- **The clock** that decides the day is the database's (the one `tick` passes). If an instance called
  `housekeeping` with another time, the day would come from that time: in the worst case a day closes before or
  after expected, without losing a sum.
- **The zone is valid.** If not, that space is skipped and reported (above); the others go on.
- **Publishing right after turning on.** Between checking the rule on turning on and publishing a version that
  breaks it there is an instant in which it is enabled and does not comply: the task covers it (next round). There is
  no data at stake.
- **The warning's memory** is lost on restart: at most the warning is repeated, once per version.

> **Note (24-Nov-2026):** what was said under "The clock" is behind: the day of a sum now comes from the
> database's time, read inside the batch under a lock the closing also takes, and the task
> respects the stop signal. What is assumed now is in
> [ADR 0135](0135-the-day-of-a-sum-is-not-a-closed-one.md).

## Proposals (they were not asked for)

- The sum in `query_run_prune_day` and closing when the day ends (the decision asked for one row per day
  and did not say how; the insert-only audit obliges closing the day to write it with the total).
- That what is enabled without complying stays enabled and inert.
- A 10-minute wait for a dataset without values, and the warning once per version.
- `localDay` repeated in `platform` instead of importing the query engine.
- That `active` on the card becomes false with a missing default value.

## Changes tests that were already in main

They are listed one by one in the PR. In short: `retention-and-audit.test.ts` (four tests expected the
row as soon as the cleanup runs: now the row comes out when the day closes), `cache-operations.test.ts` (the
card brings `blocked`), `dataset-client.test.ts` (its example card brings `blocked`) and
`schema.test.ts` (one more table and migration).

## For the tasks that follow

- **Whoever reads the audit** (a security screen, another change, an export) must know that
  `query_run.pruned` has two shapes: the old one, one per hour, without `day`, and the new one, one per day, with
  `day`, `firstAt` and `lastAt`. The old ones are not migrated.
- **A default value that does not pass its own validation** (out of range, a minimum date) keeps
  failing on each prewarming attempt. The same rule (`resolveParameters` over the default
  values) covers it by changing a line of `parametersWithoutValue`; it remains to decide whether it is "without value".
- **Another task that computes through the queue with the default values** (the scheduled refreshes of F4)
  must use `checkPrewarm`, not copy the rule.
- **Another daily or per-batch audit action** can use the same mold (table of sums per day and
  closing with `delete ... returning` in a transaction).
- **`pruneQueryRuns` changed signature**: now it receives the task's time and the retention, not the cut.

## How it is tested

See the PR: each rule has its test and it was broken on purpose to check that it goes red.

## Note of 27-Nov-2026: core's reader reads the day (ADR 0187)

`localDay` no longer repeats the function of `@mixto/query`: it reads the day with `zoneClock` of `@mixto/core`,
the same reader that `calendarDateIn` and the zone validation (`isTimeZone`) use. `platform`
still does not depend on `query`. A zone that does not exist is now an `AppError` with
`invalid_timezone`, and an instant outside the years 0001 to 9999, `date_out_of_range`; the caller
keeps skipping the space on either of the two.
