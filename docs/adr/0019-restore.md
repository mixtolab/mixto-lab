# 0019. Restore and rollback to the previous version

Phase and task: F0 · 19

Date: 2026-11-17. Status: accepted. Task 19 of F0. (0018 is used by task 16.)

## Decision

- **`deploy/server/restore.sh <respaldo>`** restores a task 14 backup into the installation in that
  folder. It checks `SHA256SUMS`; it refuses if the backup comes from a version newer than the code (it
  compares the last migration applied in the backup with the last one the image ships, and if it cannot
  read either of the two it does not proceed); without `--replace` it refuses if the database already
  has people; it stops the app, the scheduler, the daily backup and the proxy.
- **A failed restore changes nothing.** The backup is loaded with `pg_restore` into a separate database
  and its files are unpacked into a separate folder (inside the store's temporary one, which the app
  does not see and the backup does not copy). Only when both succeed is the database swapped (the old
  one is dropped and the new one renamed) and the files swapped. The checksums only say the copy matches
  the one that was made, not that it loads: that is why it is tested by loading it before touching what
  is there. It needs space for a second copy while it runs.
- **The key is checked before the app is opened.** After the swap only the app starts (migration brings
  an old backup up to the current version), without the proxy or the scheduler: nobody gets in from
  outside and nobody seals anything. If the key opens what is saved, everything is brought up. If not,
  everything is left stopped and it says so.
- **Master key check.** The installation saves a known text in `app_setting` (`secrets.key_check`),
  sealed with its key. The first call to the task entry point creates it; if it was sealed with a key
  that can now only open, it is resealed with the current one, so that rotating does not leave it
  impossible to open. `/api/health` says whether it opens. After restoring, `restore.sh` checks it as
  described above: if the key in `.env` is not the backup's, the app never gets to serve anyone or to
  seal new secrets with a key that does not match what is saved. The sealed text is saved as is: its
  format already carries a version (`mxs1`).
- **The key is kept separately and supplied at install time** (`MASTER_KEY=… ./install.sh`). The other
  secrets are generated again: they are not needed to recover the data.
- **Going back to the previous version means restoring the backup taken before updating**, with that
  version's code. Migrations only go forward and what the new version saved stays in its format (ADR
  0005), so changing only the code is not enough.

## Proposals that were not asked for

The key check (a new row in `app_setting`, with no migration); having `restore.sh` refuse without
`--replace` if there are people; having an instance with the wrong key return 503 from `/api/health`.

From the review: loading the backup separately and swapping at the end, so that a failed restore does
not leave the installation without data; and checking the key with the proxy and the scheduler stopped
(before, the app with the wrong key stayed open for one or two minutes).

## How it is tested

- `packages/platform/src/secrets/key-check.test.ts`: it is created on the first call, does not open with
  another key and is not overwritten, is resealed on rotation, and there is a single row with five calls
  at once.
- A walkthrough recorded in the F0 log: backup of an installation with data entered through the
  interface; the installation deleted entirely; a new installation with only the saved key; restoring;
  the data are identical table by table and one signs in with the same password; with a different key
  the app stays stopped; a backup from a newer version is rejected; and an update to a version with a
  new migration is undone with the backup taken before updating.
- The review repeated that walkthrough with the new script (F0 log, "Review of tasks 14, 15 and 19") and
  added: a backup that does not load or whose files do not unpack, with checksums that match, leaves the
  database and the files as they were; and during the check with the wrong key only the database and the
  app run.
