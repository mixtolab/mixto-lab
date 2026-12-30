# 0052. Upload cleanup: immutable parts, prior analysis and waiting after failures

Phase and task: F1

Date: 2026-11-19. Status: accepted, reviewed (F1-1 boundary). Fix (pending items of ADR 0040, of ADR
0043 and of Codex's finding in another change). **It replaces what ADR 0040 proposed** in "What it
costs" ("it is fixed by taking the upload's row while the part is saved"): that ADR is not edited.
Anything marked as a proposal was not requested by the plan.

## What was happening

The cleanup of expired uploads (`sweepStaleUploads` in `apps/web/src/server/files.ts`) and the upload
in parts had four intertwined problems:

1. **Prior analysis of a load (and preview).** The guard of task 19's review only checks whether the
   connection has a `materialization` row in `loading`. Before creating that row, `loadUpload` walks the
   whole file to infer types (and so does `previewUpload`). If an upload reached its 24 hours during
   that read, the cleanup deleted its parts and its row in the middle of the walk.
2. **Fixed keys that overwrite each other and races in `putPart` / `completeUpload` / cleanup.** Parts
   were saved under fixed keys (`part-000000.bin`), which `FileStore.put` replaces on writing again
   (`packages/platform/src/files/types.ts`). A slow or retried `putPart` could reach the store after
   `completeUpload` left the upload `stored` with its `sha256` fingerprint, and overwrite the bytes of
   the already saved file (reproduced on `main`: the recomputed fingerprint stopped matching
   `file_upload.sha256`). Besides, a `putPart` concurrent with `completeUpload` could mix with the
   fingerprint computation, and one concurrent with the cleanup or the discard could leave orphan parts
   in the store.
3. **Postgres locks cannot be held during I/O with the store.** Taking the row with
   `for update` or `for share` while talking to the store (as ADR 0040 suggested) occupies a
   pool connection (10 connections in `packages/db/src/client.ts`) for each part in flight or for
   a multi-gigabyte close (`UPLOAD_MAX_MB` reaches 10,240), possibly exhausting the pool and hanging
   the rest of the app. And a temporary mark with a fixed key does not close problem 2 either: if a
   slow `putPart` lasts longer than the mark, it still overwrites the fixed key after the close.
4. **A queue that does not advance.** `sweepStaleUploads` always took the 200 oldest expired uploads
   (`UPLOAD_SWEEP_BATCH`). If those kept failing to delete their parts, the following ones were never
   attempted and every failure was logged alike, as `warn`.

## Decision

**Two central invariants:**

1. **Immutable parts through a manifest table (`file_upload_part`).** Each write of a part
   goes to a new key that is never overwritten (`uploads/<espacio>/<subida>/part-NNNNNN-<azar>.bin`).
   Once an upload becomes `stored`, no row of `file_upload_part` changes: the bytes of
   a saved file are immutable forever.
2. **No Postgres transaction or lock stays open during I/O with the store**
   (`deps.files.put`, `get`, `list`, `delete`). All coordination happens through short
   transactions on `file_upload`, `file_upload_part` and `file_upload_gc`.

The HTTP API (`PUT .../parts/<n>`, `POST .../complete`, `POST .../preview`, `POST .../load`,
`DELETE .../[uploadId]`) and its responses do not change.

### Schema and conversion (`0026_file_upload_sweep.sql`)

A new migration is added (`packages/db/drizzle/0026_file_upload_sweep.sql`, without touching any
migration in `main`, ADR 0048):

- **`file_upload`:** adds `lease_until`, `lease_count` (read protection), `discarding_at`
  (permanent discard mark), `claim_id`, `claim_until` (temporary deletion claim outside a
  transaction), `cleanup_attempts` and `cleanup_next_at` (wait after failures), plus the partial index
  `file_upload_sweep_idx`, the uniqueness `(workspace_id, id)` and the constraints
  `file_upload_lease_check`, `file_upload_claim_check` and `file_upload_cleanup_check`.
- **`file_upload_part`:** primary key `(upload_id, part_index)`, unique `storage_key`,
  `size_bytes`, composite foreign key `(workspace_id, upload_id)` with cascading deletion from
  `file_upload`.
- **`file_upload_gc`** (proposal): a bounded queue for collecting objects (`kind = 'object'`) and
  specific folders (`kind = 'folder'`) with `run_after`, `claim_id`/`claim_until` and `attempts`.
  It deliberately has no foreign key to `file_upload` (it must survive the upload's deletion), it does
  have one to `workspace`, cascading.
- **Conversion of already saved uploads:** the same migration fills `file_upload_part` for every
  existing upload with `status = 'stored'` using its current keys (`part-NNNNNN.bin`) and the
  exact size of each part (`part_size` and the rest in the last part).

### 1. Upload through immutable parts (`putPart`) and atomic close (`completeUpload`)

- **`putPart`:** it validates without locks that the upload is open and the size/index match, records
  the new key in `file_upload_gc` (`kind = 'object'`, `run_after = now + UPLOAD_ORPHAN_GRACE_MS`, 15
  minutes) and writes the object with `deps.files.put(key, body)` **outside a transaction**. Then, in a
  **short transaction** (`for update` on `file_upload`):
  - it checks that the upload still exists, `discarding_at is null` and `status = 'uploading'`;
  - it consumes its reservation in `file_upload_gc` (`delete ... where claim_id is null returning id`): if
    the reservation already expired and the collection could have deleted the key, it rejects with `conflict`
    (`part_expired`) so as never to point at a deleted object;
  - it records `(upload_id, part_index) -> key` in `file_upload_part`; if it replaced a previous key of
    the same index, it leaves the old key in `file_upload_gc` with `run_after = now`.
  - Outside the transaction it immediately deletes its own object if it was rejected (and responds
    `not_found` or `conflict`/`upload_complete`), or the replaced object if it confirmed. If the
    immediate deletion fails or the process dies, the entry in `file_upload_gc` collects it later.
- **`completeUpload`:** in a **short transaction 1** it reads the current list of `file_upload_part`
  and checks that all parts are there with their exact size. It computes `sha256` reading exactly
  those immutable keys **outside a transaction** (if some object was replaced and deleted in
  between, it queries again and responds `conflict`/`upload_changed`). In a **short transaction 2**
  (`for update` on `file_upload`) it reads `file_upload_part` again and moves to `stored` only if the
  upload is still open and the list of parts is identical to the one used to compute the fingerprint; if
  it changed, it responds `conflict` (`upload_changed`) so the client retries. On confirming
  `stored`, it schedules a `folder` entry in `file_upload_gc` for `now + UPLOAD_ORPHAN_GRACE_MS`.

### 2. Cleanup, discard and orphan collection without listing all of `uploads/`

- **Cleanup and discard (`sweepStaleUploads`, `discardUpload`, `deleteUpload`):** in a **short
  transaction 1** they mark `discarding_at = coalesce(discarding_at, now)` and a temporary claim
  `claim_id`/`claim_until` (10 min; the cleanup only on expired rows or ones already marked
  `discarding_at`). From that instant `putPart`, `completeUpload`, `previewUpload` and `loadUpload`
  reject with `not_found`, and `listFiles` hides the row of `pending`. Outside the transaction they
  delete both the known keys in `file_upload_part` and everything that appears on listing the folder
  `uploads/<espacio>/<subida>/`. In a **short transaction 2** they delete the row (cascading to
  `file_upload_part`), record the audit (`file_upload.expired` or `file_upload.deleted`) and schedule a
  `folder` entry in `file_upload_gc` for `now + UPLOAD_ORPHAN_GRACE_MS`. If the process dies halfway,
  `claim_until` expires and the following pass of `sweepStaleUploads` resumes from `discarding_at`.
- **Bounded collection of ownerless objects (`file_upload_gc`, point 5, proposal):** the whole root
  `uploads/` is never listed (it does not scale with thousands of uploads). On each round of
  `sweepStaleUploads` up to 200 expired entries of `file_upload_gc` are processed:
  - `kind = 'object'`: deletes the exact key if it is not referenced in `file_upload_part`. It collects
    any `putPart` that died between `files.put` and the transaction that records it, or before deleting
    a replaced/rejected object.
  - `kind = 'folder'`: lists only the folder `uploads/<espacio>/<subida>/` of that closed or deleted
    upload and removes any object whose key is not in `file_upload_part` (all, if the upload was
    deleted). It collects even objects without any row in the database (for example a failure when
    registering `object` or leftovers of a late `putPart`).
  - **What it assumes, and what happens if the assumption fails:** the collection assumes that no single
    4 MB `putPart` takes longer than `UPLOAD_ORPHAN_GRACE_MS` (15 minutes) to complete its `files.put`
    call **and at the same time** dies right after writing, before running its immediate deletion
    (`deleteGcObjectNow`). If a `putPart` takes longer than 15 minutes and survives, its short
    transaction sees that its reservation expired or that the upload already closed/was deleted and
    deletes its own object immediately (it leaves no orphan or corrupts `file_upload_part`). Only the
    simultaneous double failure (write > 15 min + process crash in the millisecond after `files.put`)
    would leave an object without reference in `uploads/<espacio>/<subida>/`, recoverable only with a
    manual audit of prefixes in the file store.

### 3. Protection of preview and load (`previewUpload` and `loadUpload`)

- Both call `holdStoredUpload` in a short transaction: they reject cleanly with `not_found` if
  `discarding_at` is already set, take the shared mark (`lease_count + 1`,
  `lease_until = now + MATERIALIZATION_MAX_LOAD_MS`, 50 min) and read the current keys from
  `file_upload_part` (never fixed keys).
- While they read parts, `renewUploadHold` (proposal) renews `lease_until` if half the deadline is
  crossed; in `finally`, `releaseUploadHold` subtracts from `lease_count` (and empties `lease_until` at
  zero). If the process dies, the mark expires by itself when `lease_until` is reached.
- Everything that reads or deletes parts (`previewUpload`, `loadUpload`, `completeUpload`, `discardUpload`,
  `deleteUpload`, `linkUpload`, `sweepStaleUploads` and `removeConnectionFiles`) goes through
  `file_upload_part` (and listing the specific folder on deleting).

### 4. A queue that advances and logging of repeated failures

- If the deletion fails in `sweepStaleUploads`, `claim_id`/`claim_until` is released (keeping
  `discarding_at`), `cleanup_attempts` is incremented and `cleanup_next_at = now + espera` is set with
  an exponential wait from 2h to 24h (`UPLOAD_CLEANUP_BACKOFF_BASE_MS` to
  `UPLOAD_CLEANUP_BACKOFF_MAX_MS`, proposal), longer than the hourly cadence (`every 1h`).
- The query orders by `cleanup_next_at asc nulls first, created_at asc, id asc`: the uploads that
  never failed always go first, even when the wait of a broken batch expired.
- From the third consecutive failure (`UPLOAD_CLEANUP_ERROR_THRESHOLD`, proposal), the log level goes
  from `warn` (`file_upload.cleanup_failed`) to `error` (`file_upload.cleanup_failed_repeatedly`).
  `file_upload_gc` applies the same exponential wait and the same escalation (`file_upload.gc_failed` /
  `file_upload.gc_failed_repeatedly`).
- Proposal: `apps/web/src/server/tick.ts` passes the queue's `now` and `signal` to `sweepStaleUploads`.

## What it costs

- Two small tables (`file_upload_part` and `file_upload_gc`) and two short transactions per
  operation (`putPart`, `completeUpload`, `discardUpload`, `sweepStaleUploads`) instead of a
  fixed key; each transaction lasts milliseconds and never holds pool connections during I/O.
- An upload whose parts always fail on being deleted stays marked `discarding_at` in `file_upload`,
  retrying once a day at level `error` until the store is fixed.

## For the tasks that follow

- **Files: bounded batches and delimiter and another change (checking text on completing):**
  `completeUpload` reads the immutable parts of `file_upload_part` outside a transaction and confirms
  `stored` only if the manifest did not change; any check on completing reads those
  same objects without holding locks in Postgres and with the guarantee of immutability.
- **ADR 0040, no contract approved by the team and no sensitive route were touched**
  (`docs/templates/sensitive-routes.md`).
