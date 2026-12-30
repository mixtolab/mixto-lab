# 0077. The audit log is ordered and paginated by database time

Phase and task: F1

Date: 2026-11-20. Status: accepted, reviewed. Fix (N3; a Codex P2 finding
in another change). Anything marked as a proposal was not requested.

## What was happening

The audit list was ordered by `id` (`desc(auditLog.id)`) and paginated with `id < cursor`. The
`id` is a UUID v7 made with each process's clock; the time the screen shows is `at`,
the one the database put. With two instances and clocks out of step, a row written later by the
instance that is behind has a smaller `id` and came out lower than another with an earlier `at`: the order did not
follow the time that is seen. The comment in `audit.ts` gave it as exact.

## Decision

1. **It is ordered by `at` and, at equal time, by `id`, from newest to oldest.** `at` is
   written by no process: `recordAudit` does not pass it and the column has been `DEFAULT now()` since
   migration 0000 (checked: nothing in the product inserts into `audit_log` with a time of its own). It is
   the database server's time, so all instances share a single clock.
   `now()` is the start of the **transaction**, not of the statement: the rows of the same
   transaction tie, and that is why the tie-break by `id` is needed. `id` works there because a
   single process makes it, which makes it increasing (`createUuidv7Generator`, with a counter within a millisecond).
2. **The cursor is `{ at, id }`, both mandatory.** The next page is asked for with the
   row comparison `(at, id) < (cursor.at, cursor.id)`, which follows the index order and does not
   lose those that tie on `at`.
3. **`at` travels in the cursor as text with microseconds**, `AAAA-MM-DDTHH:MM:SS.ffffffZ`, which
   the database itself writes (`to_char(at at time zone 'UTC', …)`, which does not depend on the session's
   zone) and which goes back with `::timestamptz`. Not as `Date`: Postgres saves microseconds and a
   JavaScript date only milliseconds. With a rounded cursor, a row at `.123400`
   was left out after one at `.123456`, because `.123400 < .123000` is false. The test
   covers it. The cursor leaves the app in the screen's address (`?after=<at>_<id>`);
   `encodeAuditCursor` and `parseAuditCursor` (in `@mixto/db`) are its only reader and writer.
4. **The index** `audit_log_workspace_at_id_idx` on `(workspace_id, at, id)`, in migration
   `0029_auditoria_por_hora_de_la_base`, replaces that of `(workspace_id, at)`, which was left as its
   prefix (each row of an insert-only table paid for both). A btree is walked
   backwards, so it serves `order by at desc, id desc` just the same with the space filter and the range of
   times; a test looks at the plan (with the sequential scan turned off, because the test table is
   small) and requires the index and no `Sort`. The action and person filters are still applied
   as a filter over that scan, as until today.

## An old cursor, or an invented one

A link saved from before (`?after=<uuid>`, only the `id`) **is rejected, not understood**. Reason:
that `id` was the last of a page ordered by `id`; going on from there with the new order
(looking up its `at` and continuing) would show repeated rows or skip others, which is precisely what this
fix removes. A rejection is the only thing that does not return wrong rows. The same holds for a
cut or invented one.

- `parseAuditCursor` returns nothing for everything that is not a complete cursor: `at` with six
  decimals and a real time (not a 30th of February or 25 h), `id` a UUID. That is why nothing of
  what arrives through the address reaches SQL without validating.
- `parseAuditQuery` marks `staleCursor` and the screen starts from the beginning, **with a visible
  warning** (`settings.audit.staleCursor`, es and en). It is not a 500 error or an empty list.
- `listAudit` throws `TypeError` if it is passed a badly formed cursor: whoever calls it without going through
  `parseAuditCursor` sees it, does not receive wrong rows.

## Assumptions and what happens if they fail

- **The database's time is only compared with itself.** If the database server's clock
  goes back (a clock adjustment), two rows may be left with `at` out of the order they were
  written in. The list is still a total and stable order by (`at`, `id`); no row is lost or
  repeated. What is seen is the time the database saved.
- **Two long transactions.** `now()` is the start of the transaction: one that starts earlier and
  commits later leaves its row "older" than another already committed. It is the time the row says it
  has. If that time falls inside a page someone already read (it is newer than their cursor), that
  walk does not show it; if it is older than the cursor, it comes out on the next page (corrected
  in the review: it said the opposite). It is inherent to paginating by time over rows committed
  out of order; the alternative (paginating by a commit sequence) does not fit in this task
  and loses no data: the row is there, and appears on opening the list again.
- **The index is created with `CREATE INDEX`, which blocks inserts while it runs; reads
  go on.** The migration first creates the new index and then removes the old one (order
  put by hand in the review; see "Changes from the review"). While the index is built,
  whoever writes to `audit_log` waits (every administration change writes its row) and the
  audit screen is still read. Removing the old index, at the end, takes the strongest
  lock on the table until the migration transaction commits: from then on reads wait
  too. It is an instant if 0029 is the last pending one; if the installation has
  later migrations pending, which go in the same transaction, it lasts as long as those take.
  The migration runs under the migrations lock, before the app serves, and `audit_log`
  grows by administration changes, not by queries: building takes seconds even
  with millions of rows. If a future installation had a much larger table, the change
  would be a `CREATE INDEX CONCURRENTLY` outside a transaction, which today's migrator does not do.
- **While migrating, no transaction reads `audit_log` and then writes to it.** It is the
  cost of 0029's order (create and then remove): the migration first takes a medium
  lock and then asks for the strong one. If at the same time another transaction already read `audit_log` and then
  wants to write to it, the two stay waiting for each other, and the database instantly cuts the one that asked
  second (40P01): either the migration, which is undone whole and run again, or the other
  transaction, which fails with its error and leaves nothing half done. Nothing is lost or corrupted.
  Today it does not happen: the only thing that reads `audit_log` is the audit screen, outside a
  transaction, and whoever writes a row does not read it before (a transaction that only writes waits
  and goes on, without being cut). With the previous order that case only waited. Whoever adds a transaction
  that reads the audit and then writes it has to know it.
- **No data changes.** The migration only changes an index. It was tested on an empty database and
  on one with audit rows, applied twice (`migration-0029.test.ts`).

## For the tasks that follow

- **Any list paginated by a time** (the run history of task 30, for
  example) must order by the column the database put and break ties by a unique column, with
  the row comparison and an index that follows that order. And the cursor carries the time **as text
  with microseconds**, not as `Date`. Do not order by an `id` made by a process.
- The pagination test in `audit.test.ts` (rows in the same microsecond, in the same millisecond and on
  another day, with pages of 1, 2, 3 and 4) is the template for that test.
- Old audit screen links stop working (the screen warns and starts from the beginning). There is no need
  to convert them.

## Changes from the review

A review of its own (2026-11-20), in another session and from scratch. **No serious findings.** The
first pass did not change code, tests or the migration; the second (below, "The order of the migration")
swapped the two statements of 0029 and added a test for it, because it was a minor issue that could only
be fixed before going into main. Codex did not review this PR (it failed because of the account's usage
limit), so there were no threads to read. The other minor ones were left in the review report, for an
issue. What was checked, with its own reproductions, not committed:

- **The done condition.** The PR's tests pass, and fail if the fix is removed: with the order by `id`,
  with the cursor truncated to milliseconds, with the comparison without the `id` and with `<=` instead
  of `<`.
- **The real screen.** A temporary walk with 130 seeded rows (60 in the same microsecond, 40 in the same
  millisecond and 30 from other days) plus the first start's row showed them all, each once and in the
  database's order, following the "See older" link. A cursor from before (only the `id`), one with an
  impossible date, one with another time zone, one with SQL appended, a repeated one and one of 5,000
  letters give the list from the beginning with the warning, without error. No walk of the repo covers
  this (left as a minor one).
- **The cursor against the database.** The extremes the parser accepts (years 1000 and 2999, a 29th of
  February, an uppercase `id`) give no error in Postgres. A cursor taken from another space only sets a
  position: rows always come from the space of whoever asks. The traversal does not change with another
  time zone or date style in the session (tested with three); no test of the PR covers that: removing
  `at time zone 'UTC'` leaves them green (minor).
- **The real query's plan** (the one `listAudit` builds, with its `left join`), over 300,000 rows in
  five spaces and without touching the planner: it scans `audit_log_workspace_at_id_idx` backwards, with
  the space, the range and the row comparison inside the index condition, without sorting separately.
  The PR's test looks at a hand-written query and with sequential scans turned off (minor). With the
  filter of an infrequent action the planner prefers reading the space's rows and sorting those that
  match (3 ms over 60,000): it is what decision 4 already says, the action and person filters are not in
  the index.
- **The migration.** Every path that applies migrations goes through `runMigrations`, which runs in a
  single transaction: if creating the new index fails, the old one stays and the journal does not
  advance (provoked with another relation of that name; once it is removed, running again succeeds).
  Main's journal ends at 0028.

**The transaction that commits late: why it is not serious.** It was provoked with two connections. A
row whose transaction started earlier and committed after someone read the page where it falls does not
appear in that traversal; when the list is opened again it is there, in its place by time (not at the
top). If its time is older than the cursor, it comes out on the next page. Three reasons not to treat it
as a failure of this fix:

1. This PR does not create it. Before, the `id` was made on insert and the row only became visible on
   commit: the same case, with a window from insert to commit. Now the window runs from the
   transaction's start to the commit, somewhat wider.
2. Only the screen reads the list (`listAudit` has no other use: nothing exports it or keeps a progress
   mark over it), each page is a new query and the row is never missing from the table. It is an
   assumption stated in the PR, and if it fails no data is lost or corrupted.
3. The robust way did not fit: ordering by commit needs a sequence Postgres does not provide without
   serializing every transaction that writes audit rows, and it would show times out of order.

It remains open, as the PR already said, for the day something reads the audit in chunks and must not
skip anything (an export, a feed to another system): that must not be done with this cursor.

**The order of the migration (a time-bound minor, fixed in the review).** 0029 came out of `db:generate`
removing the old index first and creating the new one afterwards. Removing an index takes the strongest
lock on `audit_log` until the migration transaction commits: while the new index was built, reads (the
audit screen) were also left waiting, not only inserts, which was the only thing this ADR said. It was
measured with a second session. It was minor (with old instances stopped for the upgrade, as the team
decided for this version, nobody notices), but time-bound: a migration already in main is not edited
(ADR 0048). That is why it was fixed here, in place, before 0029 went into main:

- 0029 first creates the new index and then removes the old one. The order was set by hand and the file
  says so, so nobody reverses it when regenerating. The schema and its snapshot do not change:
  `db:generate` produces nothing new, and `check-migrations` and `check-migrations-fixed` pass.
- `migration-0029.test.ts` adds a test: it applies the migration's statements in order, with the
  migrator's reader and inside a transaction that stays open, and after each one, up to the one that
  creates the index, another session reads the list with `listAudit`. With the previous order it fails
  (the read is left waiting, 55P03). The read's deadline only bounds that failure: with no conflicting
  lock there is no wait.
- It does not overpromise: inserts still wait while the index is built, and from the old one's removal
  until the transaction commits reads wait too ("Assumptions and what happens if they fail" covers it in
  full).
- It has a cost, left as an assumption: the migration now upgrades its lock halfway through. Provoked
  with two sessions: a transaction that reads `audit_log` and then writes to it, at the same time as the
  migration, ends in a deadlock that the database breaks immediately (40P01) by failing whichever asked
  second; the migration was seen to fail (it is rolled back whole) and, with the other arrival order,
  the other transaction. With the previous order the migration only waited. A transaction that only
  writes is not killed in either order. Today no transaction of the product reads and then writes the
  audit.
- If 0029 is regenerated because it collides with another migration (ADR 0062), `db:generate` restores
  drizzle-kit's order and erases the comment: the new test turns red, and that is due to the order, not
  flakiness. The `CREATE INDEX` has to be put first again.
- The fingerprint of 0029 changes. A database that applied the previous version of this branch (from a
  working copy, never from main) is rejected by the migrator and has to be recreated.
