# 0105. The file of a table is noted with its load

Date: 2026-11-22. Status: accepted, reviewed (see "Changes from the review", at the end). Fix (N3), which came out of the
review of its own. It touches a sensitive route, `packages/platform/src/materialization/`: it goes with
its own review. It completes [ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md)
(point 5, the accounting step) and meets what
[ADR 0040](0040-file-family-reference.md) promises: the file is kept while its table exists. What is
marked as a proposal was not asked for.

## What was happening

For a table of files, the origin of the load does not live in its `materialization` row but in
`file_upload` (ADR 0091, point 3): `tableName` says which table the file feeds and `load` says
with which options it was read. Since another change, the row becomes `ready` in the same transaction in which the
store changes the table. But `loadUpload` (`apps/web/src/server/files.ts`) noted the file
afterwards, in another transaction (`linkUpload`). If the process died between the two:

- the table and its row were those of `b.csv`, and `listFiles` still said it came from `a.csv`;
- `b.csv` was left as a waiting file (`tableName` null), and the cleanup deleted it after 24
  hours: the file of a table that exists was lost, what ADR 0040 promises not to do;
- "load again" with what the screen shows (the file, its options) put the data of
  `a.csv` back, without warning.

It happened the same with a first load: the table was left ready without a noted file.

## Decision

### 1. `materialize` receives one more step: `onReady`

```ts
type MaterializedStep = (tx: DatabaseExecutor, record: MaterializationRecord) => Promise<void>;
// MaterializeRequest.onReady?: MaterializedStep
```

`materialize` runs it inside the accounting step (`account`, ADR 0069), which the store executes
in the same transaction in which it changes the table: after leaving the row `ready` and noting the
audit, with the row as it was left. What it notes is committed or rolled back together with the table and its
row. If the step fails, the store rolls everything back, the load fails with that error and the `catch` of
`materialize` leaves the row `failed` with what was there before intact (the same path as a death after
the step, which another change already tested).

- **It is optional.** Without it, `materialize` does the same as before: the API (ADR 0091) and the refresh
  do not pass it and nothing changes for them.
- **Contract of the step**, written in the type: it runs inside the store's transaction, so
  it must be short, touch only the app's database (through `tx`) and wait for nothing outside; what is slow
  goes after `materialize` returns. The locks: that of `files.ts` touches only
  rows of `file_upload` and `file_upload_gc`. The other operations that take rows of
  `file_upload` with a lock (`holdStoredUpload`, `renewUploadHold`, `releaseUploadHold`, `putPart`,
  `discardUpload`, `deleteUpload` and the cleanup) take them each in its own transaction and do not ask for
  `materialization` or the store's lock inside it; `removeTable` removed the table in one
  transaction and the files in others (since the review it releases them in that of the removal: see "Changes
  from the review", serious 2). If they ever crossed, Postgres cuts one of the two; if
  it were this one, the load is rolled back entirely, without losing or corrupting anything.

### 2. `files.ts` notes the file there

`linkUpload` now receives the transaction and only touches the database: it deletes the rows of the previous
files of that table (of this connection, ADR 0064), leaves noted the folder of each in
`file_upload_gc` and notes `tableName` and `load` on the new file. The previous files are read **with a lock**
(`for update`, in id order) and, once taken, only those still of that table count: if
another load has just moved one to another table, this one waits for it to finish and does not delete it (the file
of a table that exists). The objects of the released
files are deleted afterwards, with the load already committed (`deleteReplacedUploads`). If that fails or the
process crashes, the `file_upload_gc` queue, already noted in the same transaction, collects them: nothing
of what must stay is lost, only what must go takes longer to go.

### 3. If the file can no longer be noted, the load does not change the table (proposal)

Before, the `update` of the new file did not check that it had touched a row: if the file was no longer
there, the table changed all the same and was left without a file. Now the `update` requires the file to
exist and not be in discard (`discardingAt` null) and fails with `not_found` otherwise: the load is
rolled back entirely. It should not happen (the upload is taken by the load while it runs, with its
lease renewed), but the assumption no longer rests on keeping quiet: if it fails, the table stays the
previous one, with its file.

## What is assumed and what happens if it fails

- **It is assumed** that the accounting step runs only once and inside the store's
  transaction (ADR 0069, checked by the conformance suite). If a store ran the step outside
  the transaction or without it, `materialize` already says so (`internal`); the step of `files.ts` adds
  no assumptions.
- **It is assumed** that the upload's lease prevents the cleanup or a discard from touching it
  while it loads. If it fails, the `update` with `discardingAt` null detects it before committing.
- **If the response of the commit is lost**, `materialize` already checks that the row was left
  `ready` with this load number and takes it as finished: since the file was noted in the
  same transaction, it was also noted.
- The table of one load with the note of another is never left, nor is the file that feeds
  a table that exists deleted, at any point of death: before committing, everything is as before; after,
  everything is new. The only thing that can be left halfway is deleting the objects of the previous
  file, which the queue finishes.

## Alternatives seen

- **Noting the file before the table change.** It moves the window to the other side: if the process
  dies, the new file says it feeds a table that is still the previous one, and "load
  again" would load a file the table does not have. It closes nothing.
- **Moving the origin to the `materialization` row** (a column with the file). It would make the
  table and its origin always commit together without an extra step, but it changes ADR 0091 (point 3),
  asks for a migration and moves the cleanup and `listFiles` to read from elsewhere. It is bigger than this
  fix and gives no more than the step; if more connectors store origin outside `materialization`, it
  can be looked at again.
- **A repair step on startup** that notes the files again. It fixes the symptom
  after it has already happened, and in between the cleanup can delete the file.

## For the tasks that follow

- Whoever adds something else that must commit together with the table (another origin, an index) puts it in
  `onReady`, not after `materialize`. If it does not fit in a short transaction, it does not belong to this step.
  What must go together with the table goes in `onRemoved`, the mirror step of the removal (review).
- The two things the builder left here as open (removing a table in two stages, and
  loading into another table an already noted file) were reproduced and closed by the review: see "Changes
  from the review".

## Changes from the review

A review of its own (2026-11-22), in another session and from scratch, with Fable 5.2
(`claude-fable-5-2`) and high effort. The done condition is met: its three
tests fail with the previous code (6 of the 8 of `files.test.ts` fail against main's `files.ts` and
`service.ts`) and each breakage on purpose goes red. The step really runs in the store's
transaction, with its same connection. The two things the PR left in "What remains open" were reproduced
and are serious findings: they break the same promise of ADR 0040 as the issue. They were fixed in the review
PR, within the two files the PR already touched, each with tests that fail without the
fix.

**Serious 1, of the phase: an already noted file was loaded into another table, and then the
file of a table that exists was deleted.** `loadUpload` did not look at `tableName`. Nothing needed to
die, and it was reachable from the screen: "Load again" with the name changed sends the same
file, another table and without `replaces` (`components/files/file-preview.tsx`).

- _Reproduction:_ load `a.csv` into `pedidos`; load `a.csv` into `otra`. `pedidos` is left without a
  file (`listFiles` shows it without it and no longer offers "Load again") and `a.csv` says it feeds
  `otra`. Removing `otra`, or replacing it with `b.csv`, deletes `a.csv`: `pedidos` exists and its file
  no longer does.
- _Classification:_ of the phase, by the criterion with which another change was classified (the file
  ADR 0040 promises to keep while its table exists is deleted). If only the rows that are queried
  count as data, it is of maintenance: no row is lost. The orchestrator decides.
- _Fix_ (`files.ts`), **the review's proposal** (rejecting was not asked for; it is what
  fits without changing the shape of `file_upload`): a file feeds a single table, so one that
  already feeds one is only loaded again into that one. Loading it into another answers `conflict` with reason `in_use` and the table
  (the same reason with which `discardUpload` refuses to discard it). The `update` of
  `linkUpload` decides it, **inside the load's transaction** and with the row taken (`table_name` null or
  equal to the table): it also holds if another load noted the file while this one was reading it. `loadUpload`
  also says it before reading anything, so as not to go through the file in vain; removing that entry
  check the tests stay green, because the one that decides is that of the transaction.
- _Tests_ (`files.test.ts`): "cargarlo con otro nombre se rechaza, y la primera tabla sigue con su
  archivo" and "si otra carga lo anota mientras esta lo lee, esta no se lo lleva". Without the condition
  of the `update`, the second goes red; without the fix, both.
- _What changes for the person:_ in "Load again", changing the name no longer creates a second
  table of the same file; the load is rejected. The screen does not yet have a text of its own for
  that rejection (minor 1). To have two tables of the same content the file is uploaded again.
  Really allowing it asks that a file can feed several tables (another shape of
  `file_upload`, with a migration): it is not of this fix.

**Serious 2: removing a table released its file at another time.** `removeTable` removed the table and
its row (one transaction) and then looked for and deleted the files that fed it.

- _Reproduction and classification:_
  - If the process dies in between, or if the file store does not respond just then (nothing
    dies there), the file is left with the `tableName` of a table that does not exist: `listFiles` does not
    show it, `discardUpload` rejects it (`in_use`) and the cleanup never collects it, not even if it was already
    marked "in discard", because it only looks at those without a table. Run at 30 days: it is still
    there, with its chunks. It loses no data and opens no access: **of maintenance** (what the person
    asked to delete stays stored without a deadline).
  - If between the two times another request loads the same file as a new table, the removal goes on and
    deletes the file of that new table, which exists. It is the promise of ADR 0040: **of the phase** by
    the same criterion, although the race is narrow and asks to call the API by hand (the screen does not
    offer that file).
- _Fix:_ the mirror of `onReady`. `removeMaterialization` receives an optional step
  `onRemoved(tx, fila)` (`RemovedStep`, `service.ts`) that runs inside the accounting step of the
  removal, in the transaction in which the store removes the table, after deleting the row and noting the
  audit. If it fails, the table and the row come back. Without it, the removal is the usual one: the others that
  call it (`dropEmptyFailure`, `removeConnectionFiles`) do not pass it. `removeTable` releases there the
  files of the table (`releaseTableUploads`, `files.ts`): they are left without a table and "in discard"
  (`table_name` and `load` null, `discarding_at` set, lease at zero). From when that is
  committed, no preview or load takes them (`holdStoredUpload` and the `update` of `linkUpload`
  reject a file in discard) and the usual cleanup finishes them on its next round,
  without waiting the 24 hours. Deleting the objects still follows afterwards, outside the transaction, with
  `deleteUpload`, which notes who asked for it.
- _Locks:_ the step takes rows of `file_upload` inside the removal's transaction, which already
  holds the connection's lock, the same as `linkUpload` in that of the load. The two go in series
  because of that lock, and nobody who takes a row of `file_upload` asks afterwards for the accounting row or
  the store's lock. The wait has the deadline of the store's transaction (`lock_timeout`).
- _Tests:_ in `files.test.ts`, "si el proceso muere justo después de quitar la tabla...", "si el
  almacén de archivos no responde al quitar la tabla...", "una carga del mismo archivo entre la
  baja y el borrado no deja una tabla sin su archivo" and "si la baja se deshace después de soltar el
  archivo, la tabla y su archivo siguen como estaban"; in `service.test.ts`, three of the step (it runs
  with the row already removed and commits with the removal; if it fails, everything comes back; a removal that removes
  nothing does not run it). With `removeTable` as before the four fail; without calling the step, those four
  and two of the three.

**What is assumed and what happens if it fails** (from the review). That a store runs the accounting step
of the removal inside its transaction (ADR 0069). One that did not would already fail (`internal`). There
are no installations, so no files noted to tables that do not exist are left from before the
fix; if there were, loading a new table with that name releases them (`linkUpload`), and
deleting the connection too.

**What was checked and did not change.**

- _The wait with a deadline._ With the row of `a.csv` taken by another transaction that does not release it and a
  store with `lockTimeoutMs` of 400 ms, the load failed at 665 ms, the table, its row and its file
  were left as before, and the next load passed.
- _The cleanup at the same time as the load._ Run entirely just before the step (old file, lease
  expired): it deletes the file, the step detects it and the load is rolled back (`not_found`). Run
  after the step and before committing: it skips the taken row and deletes nothing.
- _The others that call `materialize`_ (the API, the refresh) do not pass the step, and no test
  of theirs changed. The PR only adds tests: it loosens none.
- _Codex_ failed reviewing the tip (usage limit) and left no threads.

**Two corrections to what this ADR says.**

- _Against whom the lock on the previous files protects_ (point 2). The race it names,
  "another load has just moved one to another table", does not happen between two loads: both are of the same
  connection, and the Postgres store does its table changes in series with the connection's
  lock. Besides, since the review, a noted file no longer moves to another table. The lock
  stays: it orders the load with whoever takes those rows outside a table change (a lease, a
  delete), and it costs nothing. Its test simulates the race with a transaction by hand.
- _The breakages on purpose._ Without calling `onReady`, the 8 of `files.test.ts` and 2 of the 5 of
  `service.test.ts` fail (the PR and the log say 6 of 7). The others give what they say: with
  `linkUpload` on `deps.db`, 4 of 8; without the lock, 1 of 8; with the step after the table
  change in a transaction of its own, 6 of 8 and 1 of 5.

**Minor ones (they go to an issue, they are not fixed here).**

1. The screen has no text of its own for the `in_use` rejection of a load: "Load again" with
   the name changed shows the generic error. The language key (es, en) and its case in
   `lib/file-upload.ts` are missing, or leaving the name fixed when loading again, as the resources
   screen does.
2. If the step of `files.ts` waits for a lock longer than the deadline, the load fails with the driver's
   raw error (`internal`, a 500) and not with one that invites retrying. It loses nothing.
3. `removeTable` answers with an error when the file store does not reply, although the table was already
   removed and the file was left for the cleanup; and what the cleanup finishes is noted as
   `file_upload.expired`, without a person, not as `file_upload.deleted` of whoever removed the table.
4. On replacing a table, `linkUpload` releases the previous file even if a preview is
   reading it (it does not look at its lease): that preview fails with `internal`. It is from before.
5. The test of the lock's race waits in a loop without a deadline of its own: if the load finished
   without waiting for the lock, it goes red only by the test's deadline, with a transaction open.
6. The PR and the log say "6 of 7" for the breakage "without calling `onReady`"; it is 8 of 8.
