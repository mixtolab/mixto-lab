# 0105. A table's file is recorded with its load

Phase and task: F1

Date: 2026-11-22. Status: accepted, reviewed (see "Changes from the review", at the end). Fix (N3),
which came out of an independent review. It touches a sensitive route,
`packages/platform/src/materialization/`: it goes with its own review. It completes [ADR
0069](0069-cancellation-with-its-row-and-on-the-server.md) (point 5, the accounting step) and fulfills
what [ADR 0040](0040-file-family-reference.md) promises: the file is kept while its table exists.
Anything marked as a proposal was not requested.

## What was happening

For a file table, the load's origin lives not in its `materialization` row but in `file_upload` (ADR
0091, point 3): `tableName` says which table the file feeds and `load` which options it was read with.
Since another change, the row becomes `ready` in the same transaction in which the store changes the
table. But `loadUpload` (`apps/web/src/server/files.ts`) recorded the file afterwards, in another
transaction (`linkUpload`). If the process died between the two:

- the table and its row were `b.csv`'s, while `listFiles` still said it came from `a.csv`;
- `b.csv` was left as a pending file (`tableName` null), and the cleanup deleted it after 24 hours: the
  file of an existing table was lost, which ADR 0040 promises never to happen;
- "load again" with what the screen showed (the file, its options) silently restored `a.csv`'s data.

A first load had the same problem: the table was left ready without a recorded file.

## Decision

### 1. `materialize` receives one more step: `onReady`

```ts
type MaterializedStep = (tx: DatabaseExecutor, record: MaterializationRecord) => Promise<void>;
// MaterializeRequest.onReady?: MaterializedStep
```

`materialize` runs it inside the accounting step (`account`, ADR 0069), which the store executes in the
same transaction in which it changes the table: after marking the row `ready` and writing the audit,
receiving the resulting row. What it records commits or rolls back together with the table and its row.
If the step fails, the store rolls everything back, the load fails with that error and `materialize`'s
`catch` leaves the row `failed` with the previous contents intact (the same path as a crash after the
step, which another change already tested).

- **It is optional.** Without it, `materialize` behaves as before: the API (ADR 0091) and refresh do not
  pass it and nothing changes for them.
- **Contract of the step**, written in the type: it runs inside the store's transaction, so it must be
  short, touch only the app's database (through `tx`) and wait on nothing external; slow work goes after
  `materialize` returns. Locks: `files.ts`'s step touches only rows of `file_upload` and
  `file_upload_gc`. The other operations that lock `file_upload` rows (`holdStoredUpload`,
  `renewUploadHold`, `releaseUploadHold`, `putPart`, `discardUpload`, `deleteUpload` and the cleanup)
  each take them in their own transaction and do not request `materialization` or the store lock inside
  it; `removeTable` removed the table in one transaction and the files in others (since the review it
  releases them in the removal's: see "Changes from the review", serious 2). If they ever deadlocked,
  Postgres would abort one of the two; if it were this one, the whole load is rolled back, losing and
  corrupting nothing.

### 2. `files.ts` records the file there

`linkUpload` now receives the transaction and only touches the database: it deletes the rows of that
table's previous files (within this connection, ADR 0064), records each one's folder in `file_upload_gc`
and records `tableName` and `load` on the new file. The previous files are read **with a lock**
(`for update`, in id order) and, once locked, only those still belonging to that table count: if another
load has just moved one to another table, this one waits for it to finish and does not delete it (it is
the file of an existing table). The released files' objects are deleted afterwards, once the load has
committed (`deleteReplacedUploads`). If that fails or the process crashes, the `file_upload_gc` queue,
already recorded in the same transaction, collects them: nothing that must stay is lost; what must go
just takes longer to go.

### 3. If the file can no longer be recorded, the load does not change the table (proposal)

Before, the new file's `update` did not check that it had touched a row: if the file was gone, the table
changed anyway and was left without a file. Now the `update` requires the file to exist and not be
marked for discard (`discardingAt` null), and fails with `not_found` otherwise: the whole load is rolled
back. It should not happen (the load holds the upload while running, renewing its lease), but the
assumption no longer fails silently: if it breaks, the table remains the previous one, with its file.

## What is assumed and what happens if it fails

- **It is assumed** that the accounting step runs exactly once, inside the store's transaction (ADR
  0069, checked by the conformance suite). If a store ran the step outside the transaction or skipped
  it, `materialize` already reports it (`internal`); `files.ts`'s step adds no assumptions.
- **It is assumed** that the upload's lease stops the cleanup or a discard from touching it while
  loading. If it fails, the `update` requiring `discardingAt` null detects it before committing.
- **If the commit response is lost**, `materialize` already checks whether the row ended up `ready` with
  this load number and treats it as done: since the file was recorded in the same transaction, it was
  recorded too.
- At no crash point is one load's table left with another's record, or the file feeding an existing
  table deleted: before commit everything is as before; after it, everything is new. The only thing that
  can be left half-done is deleting the previous file's objects, which the queue completes.

## Alternatives considered

- **Recording the file before changing the table.** It just moves the window: if the process dies, the
  new file claims to feed a table that is still the old one, and "load again" would load a file the
  table does not contain. It closes nothing.
- **Moving the origin to the `materialization` row** (a column with the file). It would make the table
  and its origin always commit together without an extra step, but it changes ADR 0091 (point 3),
  requires a migration and moves the cleanup and `listFiles` to read from elsewhere. It is bigger than
  this fix and gains nothing over the step; if more connectors store their origin outside
  `materialization`, it can be revisited.
- **A repair step at startup** that re-records the files. It fixes the symptom after it has happened,
  and in the meantime the cleanup can delete the file.

## For the tasks that follow

- Anything else that must commit together with the table (another origin, an index) goes in `onReady`,
  not after `materialize`. If it does not fit in a short transaction, it does not belong in this step.
  What must be removed together with the table goes in `onRemoved`, the removal's mirror step (added by
  the review).
- The two things the builder left open here (removing a table in two stages, and loading an already
  recorded file into another table) were reproduced and closed by the review: see "Changes from the
  review".

## Changes from the review

A review of its own (2026-11-22), in another session and from scratch, with Fable 5.2
(`claude-fable-5-2`) and high effort. The done condition is met: its three tests fail with the previous
code (6 of the 8 of `files.test.ts` fail against main's `files.ts` and `service.ts`) and each breakage
on purpose goes red. The step really runs in the store's transaction, on the same connection. The two
things the PR left under "What remains open" were reproduced and are serious findings: they break the
same ADR 0040 promise as the issue. They were fixed in the review PR, within the two files the PR
already touched, each with tests that fail without the fix.

**Serious 1, phase-level: an already recorded file could be loaded into another table, after which the
file of an existing table got deleted.** `loadUpload` did not check `tableName`. No crash was needed,
and it was reachable from the screen: "Load again" with the name changed sends the same file, another
table and no `replaces` (`components/files/file-preview.tsx`).

- _Reproduction:_ load `a.csv` into `pedidos`; load `a.csv` into `otra`. `pedidos` is left without a
  file (`listFiles` shows it without one and no longer offers "Load again") and `a.csv` says it feeds
  `otra`. Removing `otra`, or replacing it with `b.csv`, deletes `a.csv`: `pedidos` exists and its file
  no longer does.
- _Classification:_ phase-level, by the criterion used to classify another change (the file ADR 0040
  promises to keep while its table exists gets deleted). If only queried rows count as data, it is
  maintenance-level: no row is lost. The orchestrator decides.
- _Fix_ (`files.ts`), **the review's proposal** (rejection was not requested; it is what fits without
  changing the shape of `file_upload`): a file feeds a single table, so one that already feeds one can
  only be reloaded into that one. Loading it into another answers `conflict` with reason `in_use` and
  the table (the same reason `discardUpload` uses to refuse discarding it). `linkUpload`'s `update`
  decides this, **inside the load's transaction** and with the row locked (`table_name` null or equal to
  the table): it also holds if another load recorded the file while this one was reading it.
  `loadUpload` also rejects it before reading anything, to avoid processing the file for nothing;
  removing that early check leaves the tests green, because the transaction's check is the deciding one.
- _Tests_ (`files.test.ts`): "cargarlo con otro nombre se rechaza, y la primera tabla sigue con su
  archivo" and "si otra carga lo anota mientras esta lo lee, esta no se lo lleva". Without the
  `update`'s condition, the second goes red; without the fix, both.
- _What changes for the user:_ in "Load again", changing the name no longer creates a second table from
  the same file; the load is rejected. The screen has no dedicated message for that rejection yet (minor
  1). To have two tables with the same content, upload the file again. Truly allowing it would require a
  file to feed several tables (another shape for `file_upload`, with a migration): that is not part of
  this fix.

**Serious 2: removing a table released its file at a different time.** `removeTable` removed the table
and its row (one transaction) and then looked up and deleted the files that fed it.

- _Reproduction and classification:_
  - If the process dies in between, or the file store does not respond right then (nothing crashes
    there), the file keeps the `tableName` of a table that does not exist: `listFiles` does not show it,
    `discardUpload` rejects it (`in_use`) and the cleanup never collects it, not even if already marked
    "in discard", because it only looks at files without a table. Simulated 30 days later: it is still
    there, with its chunks. It loses no data and opens no access: **maintenance-level** (what the user
    asked to delete stays stored indefinitely).
  - If between the two steps another request loads the same file as a new table, the removal proceeds
    and deletes the file of that new, existing table. It is ADR 0040's promise: **phase-level** by the
    same criterion, although the race is narrow and requires calling the API by hand (the screen does
    not offer that file).
- _Fix:_ the mirror of `onReady`. `removeMaterialization` takes an optional step `onRemoved(tx, fila)`
  (`RemovedStep`, `service.ts`) that runs inside the removal's accounting step, in the transaction in
  which the store removes the table, after deleting the row and writing the audit. If it fails, the
  table and row are restored. Without it, removal behaves as before: the other callers
  (`dropEmptyFailure`, `removeConnectionFiles`) do not pass it. There `removeTable` releases the table's
  files (`releaseTableUploads`, `files.ts`): they are left without a table and "in discard"
  (`table_name` and `load` null, `discarding_at` set, lease zeroed). Once that commits, no preview or
  load can take them (`holdStoredUpload` and the `update` of `linkUpload` reject a file in discard) and
  the regular cleanup finishes them off on its next round, without waiting the 24 hours. Object deletion
  still happens afterwards, outside the transaction, with `deleteUpload`, which records who requested
  it.
- _Locks:_ the step locks `file_upload` rows inside the removal's transaction, which already holds the
  connection lock, just as `linkUpload` does in the load's. The two are serialized by that lock, and
  nothing that takes a `file_upload` row later requests the accounting row or the store lock. The wait
  is bounded by the store transaction's deadline (`lock_timeout`).
- _Tests:_ in `files.test.ts`, "si el proceso muere justo después de quitar la tabla...", "si el almacén
  de archivos no responde al quitar la tabla...", "una carga del mismo archivo entre la baja y el
  borrado no deja una tabla sin su archivo" and "si la baja se deshace después de soltar el archivo, la
  tabla y su archivo siguen como estaban"; in `service.test.ts`, three of the step (it runs with the row
  already deleted and commits with the removal; if it fails, everything is restored; a removal that
  removes nothing does not run it). With `removeTable` as before, the four fail; without calling the
  step, those four and two of the three.

**What is assumed and what happens if it fails** (from the review): that a store runs the removal's
accounting step inside its transaction (ADR 0069). One that did not would already fail (`internal`).
There are no installations, so no files linked to nonexistent tables remain from before the fix; if
there were, loading a new table with that name releases them (`linkUpload`), and so does deleting the
connection.

**What was checked and did not change.**

- _The wait with a deadline._ With the row of `a.csv` taken by another transaction that does not release
  it and a store with `lockTimeoutMs` of 400 ms, the load failed at 665 ms, the table, its row and its
  file stayed as before, and the next load succeeded.
- _The cleanup at the same time as the load._ Run entirely just before the step (old file, lease
  expired): it deletes the file, the step detects it and the load is rolled back (`not_found`). Run
  after the step and before the commit: it skips the locked row and deletes nothing.
- _The other callers of `materialize`_ (the API, refresh) do not pass the step, and none of their tests
  changed. The PR only adds tests: it loosens none.
- _Codex_ failed reviewing the tip (usage limit) and left no threads.

**Two corrections to what this ADR says.**

- _What the lock on the previous files protects against_ (point 2). The race it names, "another load has
  just moved one to another table", cannot happen between two loads: both belong to the same connection,
  and the Postgres store serializes its table changes with the connection lock. Besides, since the
  review, a recorded file no longer moves to another table. The lock stays: it orders the load against
  whoever takes those rows outside a table change (a lease, a delete), and it costs nothing. Its test
  simulates the race with a manual transaction.
- _The deliberate breakages._ Without calling `onReady`, all 8 of `files.test.ts` and 2 of the 5 of
  `service.test.ts` fail (the PR and the log say 6 of 7). The others give what they state: with
  `linkUpload` on `deps.db`, 4 of 8; without the lock, 1 of 8; with the step after the table change in
  its own transaction, 6 of 8 and 1 of 5.

**Minor findings (sent to an issue, not fixed here).**

1. The screen has no dedicated message for a load's `in_use` rejection: "Load again" with the name
   changed shows the generic error. Either the message key (es, en) and its case in `lib/file-upload.ts`
   are needed, or the name should be fixed when loading again, as the resources screen does.
2. If `files.ts`'s step waits for a lock past the deadline, the load fails with the driver's raw error
   (`internal`, a 500) rather than one inviting a retry. Nothing is lost.
3. `removeTable` returns an error when the file store does not respond, although the table is already
   removed and the file is left for the cleanup; and what the cleanup finishes is recorded as
   `file_upload.expired`, with no person, rather than as `file_upload.deleted` by whoever removed the
   table.
4. When replacing a table, `linkUpload` releases the previous file even if a preview is reading it (it
   ignores its lease): that preview fails with `internal`. This predates the change.
5. The lock-race test waits in a loop with no deadline of its own: if the load finished without waiting
   for the lock, it goes red only on the test's deadline, with a transaction open.
6. The PR and the log say "6 of 7" for the "without calling `onReady`" breakage; it is 8 of 8.
