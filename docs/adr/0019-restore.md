# 0019. Restore and rollback to the previous version

Date: 2026-11-17. Status: accepted. Task 19 of F0. (0018 is used by task 16.)

## Decision

- **`deploy/server/restore.sh <respaldo>`** restores a backup of task 14 into the
  installation of that folder. It checks `SHA256SUMS`; it refuses if the backup comes from a
  version newer than the code (it compares the last migration applied in the backup with the
  last one the image brings, and if it cannot read either of the two it does not go on); without `--replace` it
  refuses if the database already has people; it stops app, scheduler, daily backup and proxy.
- **A restore that fails changes nothing.** The backup is loaded with `pg_restore` into a
  separate database and its files are unpacked into a separate folder (inside the store's
  temporary one, which the app does not see and the backup does not copy). Only when both things went well is the
  database changed (the old one is deleted and the new one renamed) and the files changed. The
  fingerprints only say the copy is equal to the one that was made, not that it loads: that is why it is tested
  by loading it before touching what there is. It asks for space for a second copy while it lasts.
- **The key is checked before opening the app.** After the change only the app starts (the
  migration takes an old backup to the current version), without proxy or scheduler: nobody enters
  from outside and nobody seals anything. If the key opens what is saved, it brings everything up. If not, it leaves everything
  stopped and says so.
- **Master key check.** The installation saves in `app_setting`
  (`secrets.key_check`) a known text sealed with its key. The first call to the task
  entry point creates it; if it was sealed by a key that now only opens, it is sealed again with
  today's, so that rotating does not leave it unable to open. `/api/health` says whether it opens. After
  restoring, `restore.sh` looks at it as said above: if the key of `.env` is not the
  backup's, the app does not get to serve anyone or to seal new secrets with a key that does not
  correspond to what is saved. The sealed text is saved as is: its format already carries a version
  (`mxs1`).
- **The key is kept apart and brought on installing** (`MASTER_KEY=… ./install.sh`). The other
  secrets are generated again: they are not needed to recover the data.
- **Going back to the previous version is restoring the backup from before updating** with the code
  of that version. Migrations only go forward and what the new version saved
  stays in its format (ADR 0005), so changing only the code is not enough.

## Proposals that were not asked for

The key check (new row in `app_setting`, without migration); that `restore.sh`
refuse without `--replace` if there are people; that an instance with the wrong key answer 503 at
`/api/health`.

From the review: loading the backup apart and changing at the end, so that a restore that
fails does not leave the installation without data; and checking the key with the proxy and the scheduler
stopped (before the app with the wrong key stayed open one or two minutes).

## How it is tested

- `packages/platform/src/secrets/key-check.test.ts`: it is created on the first call, does not open with
  another key and is not stepped on, is sealed again on rotating, a single row with five calls at once.
- Walk noted in the F0 log: backup of an installation with data made from the
  interface; installation deleted whole; new installation with only the saved key; restoring;
  the data remain equal table by table, one signs in with the same password; with another key the
  app remains stopped; a backup of a newer version is rejected; and an update to a
  version with a new migration is undone with the backup from before updating.
- The review repeated that walk with the new script (F0 log, "Review of tasks
  14, 15 and 19") and added: a backup that does not load or whose files do not unpack, with fingerprints that
  match, leaves the database and the files as they were; and during the check with the wrong
  key only the database and the app run.
