# Restoring a backup and going back to the previous version

This applies to installations in server mode ([servidor.md](servidor.md)). The reasoning behind it
is in [ADR 0019](../adr/0019-restauracion.md).

To restore you need **two things that are kept separately**:

1. The backup folder (`backups/mixto-<date>`), copied off the machine.
2. The `MASTER_KEY` of the installation that made the backup, kept apart. The backup does not
   include it: without it the database is recovered, but the saved secrets do not open.

## On a new machine

For example, because the previous machine was lost.

1. Put the repository on the new machine, at the **same version** that made the backup or a newer
   one (the version is in `manifest.json`, field `mixtoVersion`).
2. Install with the key you kept:

   ```
   cd deploy/server
   MASTER_KEY='k1:…the key you kept…' ./install.sh bi.example.test
   ```

   The other secrets (`AUTH_SECRET`, `TICK_SECRET`, the database password) are created anew: there
   is no need to recover them. Anyone who was signed in will have to sign in again. A key typed like
   this stays in the terminal history: delete it afterwards, or put the key in a variable first
   without typing it on the command line (`read -r MASTER_KEY; export MASTER_KEY`).
3. Copy the backup folder to the machine and restore:

   ```
   ./restore.sh /path/to/mixto-20261118T030000Z
   ```

4. Sign in with your usual email and password. Do **not** go through `/setup`: if you already
   created an owner in the new installation, restore with `--replace` (see below).

What `restore.sh` does:

- It checks the backup's checksums (`SHA256SUMS`): a damaged or altered backup is not restored.
- It refuses if the backup comes from a newer version than the code on the machine: that version
  saved things this one does not understand. Put the code at that version and install again.
- Without `--replace`, it refuses if the database already has people in it: it does not overwrite an
  installation in use.
- It stops the app, the scheduler, the daily backup and the proxy: while it restores, nobody writes
  or signs in.
- It loads the backup into a separate database and leaves its files in a separate folder. **If
  anything fails up to this point, nothing has changed**: it says so, and `docker compose up -d`
  leaves the installation as it was. That is why you need free space for a second copy of the
  database and the files.
- Only then does it swap the database and the files for the ones in the backup.
- It starts the app alone, without proxy or scheduler, and checks that the `MASTER_KEY` opens what
  was saved. If the backup is from an earlier version, the migration brings it up to the current
  one.
- If the key opens it, it starts everything. If it does not, it leaves everything stopped and says
  so: nobody got to use the app with the wrong key. Fix the key in `.env` and run
  `docker compose up -d`.

## Going back to the previous version

Migrations only go forward, and what the new version saved stays in its format (see [ADR
0005](../adr/0005-version-de-esquema.md)): the previous version cannot open it. So going back means
**restoring the backup from before the upgrade**, not just changing the code. If you only change the
code, `migrate` refuses: it sees that the database has migrations that version does not have,
applies nothing, and the app does not start. That way the previous version never writes to a
database it does not understand ([ADR
0061](../adr/0061-comparar-las-huellas-de-las-migraciones-aplicadas.md)). There is no option to skip
that check: you restore the backup.

Every upgrade with `./install.sh` leaves that backup before touching anything:
`backups/mixto-<date>-antes-de-actualizar`, with the version that was running in its
`manifest.json`. If the new version fails:

1. Put the code at the previous version, the one that `manifest.json` names:

   ```
   git checkout <mixtoVersion of the backup>
   ```

2. Build and start that version again, and restore the pre-upgrade backup on top:

   ```
   cd deploy/server
   ./install.sh
   ./restore.sh --replace backups/mixto-<date>-antes-de-actualizar
   ```

   `./install.sh` leaves another backup before changing anything (with whatever the new version
   managed to save, in case you need to look at it) and builds the previous version. Then **it warns
   that Mixto Lab did not start: that is expected**. If the new version brought migrations, the
   previous version's migration refuses to run on that database, and the app does not start. The
   same message says that this is expected and names the backup to restore: the pre-upgrade one made
   by this version, not the one it has just taken. Carry on with that command,
   `restore.sh --replace`, which leaves the database as it was before the upgrade and starts
   everything.

   If the message names no backup, none of the pre-upgrade ones was made by the version you put in
   place: look at `mixtoVersion` in the `manifest.json` of each one, put the code at that version
   and run `./install.sh` again.

   If the new version brought no migrations, `./install.sh` starts the previous version without any
   warning. Restore anyway: what the new version saved is still in its format.

   If the upgrade failed before starting, `./install.sh` already says which backup to use.

Whatever was saved between the upgrade and going back is lost. If that matters, the backup left by
step 2 has it, but in the new version's format.

## Checking a backup without touching the installation

The checksums can be verified on any machine:

```
cd backups/mixto-20261118T030000Z && sha256sum -c SHA256SUMS
```

To prove that it restores, follow "On a new machine" on a test machine. The project's own restore
test did exactly that.
