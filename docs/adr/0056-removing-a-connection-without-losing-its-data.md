# 0056. Removing a connection without losing its data

Phase and task: F1

Date: 2026-11-19. Status: accepted, reviewed (see "Changes from the review"). Fix (Codex's P1 finding in
another change). It builds on ADR 0052 (the upload discard of another change) without undoing it. It touches a
sensitive route (`apps/web/src/server/connections.ts`, and `connection-vault.ts` and `query-run.ts`, which
only gain a read condition): it carries a review of its own.

## What was happening

`deleteConnection` checked in a short transaction that no dataset used the connection, then closed it,
removed the tables from the store and the parts of each upload, and only afterwards checked again and
deleted the row. If between the first check and the end someone created a dataset on it, the second
check rejected the deletion (`connectionInUse`), but the tables and files no longer existed: the
connection and its dataset went on, without data, and the original file could not be loaded again.
Removing the data before the deletion was secured was the mistake; no later check undoes it.

## Decision

The deletion happens in three phases, and none talks to the store inside a transaction:

1. **Mark** (short transaction). With the connection's row locked (`for update`) it runs the usual
   checks (no dataset, no table loading) and marks it "being deleted" (`connection.deleting_at`, plus
   `deleting_by`, who asked for it). In the same transaction it puts all its uploads in discard
   (`file_upload.discarding_at`, ADR 0052), so they stop accepting parts, previews and loads. If there
   is something to remove and what is needed to remove it is missing (`files`, `store` or `logger`), it
   throws inside the transaction: the mark is undone and the connection stays visible.
2. **Data** (no transaction, repeatable). It removes the tables (`removeMaterialization`: the table and
   then its row; an already removed table is not an error) and each upload by the same path as ADR
   0052's discard (mark, objects of its folder, row, and `file_upload_gc` for the late check of the
   folder). Nothing stays locked in the database while talking to the store.
3. **Row** (short transaction). It locks the row, checks no tables or uploads are left and deletes the
   connection with its audit (`connection.deleted`, on behalf of `deleting_by`).

**Who sees it.** With the mark, the connection no longer exists for anyone: `findRow` (view, change, test,
delete), `listConnections`, `listConnectionChoices`, `datasets.ts`'s dataset check,
`uploadSourceOf` (files: view, upload, `removeTable`), the catalog read (`loadSummary`, which
no longer returns the last snapshot of a marked connection) and its read of the source, the connection scope of
`cache-settings.ts` and `cache-invalidation.ts`, `sourceOf` of `query-run.ts` and the vault
(`connection-vault.ts`, which opens each session to a source) give "not found". Only `deleteConnection`
still finds it, to finish. The name of a connection being deleted becomes free (the unique
name index becomes partial, `where deleting_at is null`).

**What rejects it, in the database.** A trigger (`connection_assert_live`, migration
`0027_connection_deleting.sql`) runs before inserting a `dataset`, a `file_upload` or a
`materialization`, before moving a dataset to another connection and before putting a table back into
`loading`. It locks the connection's row (`for key share`, the same lock as the foreign key) in the
insert's transaction and, if it is marked, rejects with the constraint `connection_not_deleting`. There
are two possible orders and both close:

- The insert wins: the deletion waits for its `for update`, and on release counts the new dataset and is
  rejected (`in_use`) without having touched anything.
- The mark wins: the insert waits for its `for key share`, and on release sees the mark and is rejected.

It is a trigger and not a check on each route because the `materialization` row is inserted
inside `materialize` (`@mixto/platform`), in its own transaction: no check of the app
can share it. The app translates the rejection into "not found" (`isConnectionDeleting`).

**Who finishes.** If the process dies or the store fails in phase 2, the connection stays marked (and
hidden). The job is finished by:

- asking for the deletion again (`deleteConnection` on an already marked connection skips the check and
  carries on from where it left off);
- the queue: the task `connection.delete_pending`, every 5 minutes (`sweepDeletingConnections`, in
  `appJobsOf`). It works in rounds, `CONNECTION_DELETE_BATCH` (20) at a time: the one longest without an
  attempt goes first and the attempt is recorded before starting (`deletion_tried_at`), so one that
  always fails does not block the others. One's failure does not cut the walk and stays in the log
  (`connection.delete_failed`). It acts on behalf of `deleting_by`; if that person was deleted, of
  `null`.

## What it assumes, and what happens if it fails

- **Whoever marks locks the row with `for update` before counting.** The trigger uses `for key share`,
  which only clashes with `for update` (and with a change of key columns): a plain `update` of
  `deleting_at` would not wait for an insert in progress. Today the only one that marks is
  `deleteConnection`, which locks the row first; the tests cover both orders. Whoever adds another way
  of marking has to do the same. (`key share` was chosen and not `share` so as not to add waits or
  deadlock risk to what the foreign key already takes.)
- **An upload that already existed** does not need the trigger: the mark leaves it "in discard" in the
  same transaction, and `putPart`, `completeUpload`, `previewUpload` and `loadUpload` already reject
  anything being discarded (ADR 0052).

- **Two passes at once** (whoever retries and the queue) do not get in each other's way: each step is
  idempotent (`drop table if exists`, `delete` of an object that does not exist, a table the other
  already removed is skipped) and an upload's claim is won by the last to arrive, as in ADR 0052. If one
  finishes without the other having removed everything, the row is not deleted: it responds `conflict`
  (`in_progress`) and the queue or the retry finishes it. A connection with data is never deleted. What
  can happen, and remains open (it belongs to the store): a pass that stops between reading a table's
  row and removing it may afterwards remove the table **another** connection loaded with the same name.
  See "Changes from the review", point 3. (Since ADR 0064 no longer: each connection removes in its own
  schema, and the reproduction, which was `it.fails`, became `it`. The same name within a connection is
  still another change's.) (Closed in [ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md):
  the table and the row are removed together.)
- **Isolation.** Checking with the row locked only helps if what is counted after waiting for the lock
  is what exists at that moment. That is why the deletion's two transactions (the mark and the row) set
  READ COMMITTED themselves (`DELETION_TX`) and do not depend on how the session starts (see "Changes
  from the review", point 1). On the other side, whoever inserts can run in any mode: in READ COMMITTED
  the trigger reads the already marked row again and rejects; in REPEATABLE READ or SERIALIZABLE,
  locking a row that changed after the snapshot ends in a serialization error (`40001`): the insert is
  rejected, without losing anything. Both cases have a test.
- **An "old" load that is actually still alive** (more than `MATERIALIZATION_STALE_LOAD_MS`, 1 hour)
  does not count as a load in progress, and may write its table again after it was removed. It is the
  time assumption that already existed; this fix does not change it. The worst that happens is a table
  without a row in the store, not a dataset without data. (Closed in [ADR
0069](0069-cancellation-with-its-row-and-on-the-server.md): an old load that arrives after the removal
  no longer finds its row and does not put its table.)
- **Data deletion is not undone.** Once marked, the connection only moves toward deletion. If the person
  regrets it after the mark, there is no way back; before the mark the deletion is rejected and nothing
  was touched.

## What it costs

- Three columns and a partial index in `connection`, a unique index that becomes partial and a
  trigger on three tables. Each insert of a dataset, an upload or a table also takes
  `for key share` on its connection's row (the same its foreign key already asks).
- The person who asks for the deletion and whose store fails gets the error, and the connection disappears from
  the list even if its data is yet to be removed. The screen does not yet show "being deleted" (remains open).
- A new connection with the same name can be created while the old one finishes being removed,
  but it cannot load a table with the same name as one the old one has not yet removed
  (`table_taken`) until it finishes.

## For the tasks that follow

- **A new operation on a connection** (reading it, using it, hanging something on it) has to ignore
  those with `deleting_at`. Reads by id of `connection` already do; a new one that forgets
  `isNull(connection.deletingAt)` would show a half-removed connection. What hangs from it with
  a foreign key the trigger rejects, on being created and on moving connection. A new table
  that hangs from `connection` does not depend on someone remembering: the test
  `packages/db/src/connection-live.test.ts` walks the database catalog and fails until the
  table has its trigger (in a new migration, ADR 0048) or is exempted there, with its reason.
- **Moving or deleting data in the store** of a connection has to be done after making sure that what
  justifies it cannot be undone: first the mark (or an equivalent decision), then the I/O, and the row
  at the end.
- **Store** changes live alongside this: the old and alive load belongs to that issue. (Closed
  in [ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md).)
- **The store belongs to the space** (resolved in ADR 0064: each connection has its schema and its role,
  and removing it deletes them). The files connections' tables all live in the same schema of the space,
  and a query through a files connection reads those of the others (`connectionsSharingData` in
  `data-access.ts` says so). Checked: while a connection is removed, another files connection still sees
  its tables, and a dataset of the other that queries them loses its data on their removal. That is the
  store's design, not this fix, and remains open.
- **Screen**: showing the connections "being deleted" (and retrying) is not done; it would be a
  column `deleting` in `ConnectionSummary` with its es and en keys.

## Changes from the review

A review of its own (Fable 5.2, high effort, 2026-11-19). The three "done" conditions
were checked again: the issue's test fails on main (`8f2c756`) with the same
error and passes with the fix.

1. **Serious, fixed: the mark depended on the session's isolation.** The ADR said that in another
   isolation mode "the insert is rejected, without losing anything". It is true for whoever inserts, but
   not for whoever deletes. With the deleting session in REPEATABLE READ or SERIALIZABLE (it only takes
   the installation setting `default_transaction_isolation` on its database or its role), if a dataset
   committed while the deletion waited for the row, the deletion counted with the snapshot taken before
   the wait: it did not see it, marked, removed the tables and then could not delete the row. The
   dataset was left without data and the connection being deleted forever: the issue's exact scenario.
   Fix: the mark's and the row's transactions set `read committed` (`DELETION_TX`, in `connections.ts`).
   Test: `connection-delete.test.ts`, "con la sesión en repeatable read" and "en serializable"; both
   fail without the fix.
2. **The trigger no longer depends on someone remembering.** `connection-live.test.ts` walks
   `pg_constraint`: each foreign key toward `connection` has to go through the trigger, on inserting and
   on changing connection, or be exempted in the test with its reason. On writing it two things came
   out. `file_upload`'s key is cascading: its trigger prevents not a stuck connection but stray objects
   in the file store, so "without cascade" was not the right rule. And the case of moving an upload or a
   table toward a marked connection was missing (today no code does it):
   `file_upload_connection_moved_live` and `materialization_connection_moved_live` were added to
   migration 0027, corrected in place because it was not yet in main.
3. **Serious, left open then and now closed ([ADR
0064](0064-files-each-connection-has-its-own-tables.md)). It belongs to the store: two passes and a
   third connection.** If a deletion pass stops between reading a table's row and its `dropTable`,
   another pass finishes the deletion and another connection loads a table with the same name, the first
   one, carrying on, removes the other connection's table: its row stays `ready` and the table does not
   exist. It reproduces the same way on main with two deletions at once; what this fix changes is that
   the queue makes the second pass routine. The cause is that `removeMaterialization` removes by name
   with nothing proving the name still belongs to its row, which is point 1 of another change. It was
   not fixed here: what would fit in this PR was a claim with a deadline or a session lock, and neither
   withstands a pass that is still alive after being taken for dead. Proposal for another change: that
   removal be conditional on the table's identity (the store saves the load number next to the table and
   `dropTable` requires it), or that table and row be removed under the same lock. The reproduction
   stays in `connection-delete.test.ts` as `it.fails`: the day another change closes it, it will flag
   it.
4. **Serious, left open then and now closed ([ADR
0064](0064-files-each-connection-has-its-own-tables.md)). It was a product decision: the shared
   store.** Reproduced: a files connection A without datasets and another B with a dataset that reads a
   table of A; removing A is accepted and B's dataset is left without its table. The same happens on
   main. It was not fixed here because counting the datasets of the connections that share the store
   does not close the case: the trigger takes only the row of the dataset's connection (a dataset
   created in B does not wait for A's mark), the database does not know which connections share (the
   family lives in the app's registry), and B still sees A's tables until they are removed. Besides it
   changes what can be deleted: with that rule, A could not be removed while B had any dataset, whether
   it reads its tables or not. Proposal: first decide the rule (for example, that the database know
   which tables each dataset depends on, or that tables belong to the connection and not the space) and
   build it as a task of its own.
5. **The old load still alive: this fix does not worsen it.** With a load from more than an hour ago
   still running, removing the connection has the same result on main and here: the connection and the
   row go, and when the load finishes a table without a row is left in the store. There is no new path
   by which it comes back with a row. That loose table can be read by another files connection of the
   space: it is left to another change.
