# 0065. The serverless app compares the database with its migrations on start

Phase and task: F1

Date: 2026-11-20. Status: accepted, reviewed. Fix (N2), which comes from "What remains open" in another
change and in its review (ADR 0061, "What is assumed"). It touches a sensitive route
(`packages/db/src/migrate*`): it carries a review of its own. Anything marked as a proposal was not
requested.

## What was happening

Since ADR 0061, `runMigrations` fails if the database has a migration the files do not, and in server
mode the app does not start until `migrate` finishes (ADR 0016). In serverless the app does not migrate:
whoever publishes does. Nothing checked a previous version published without running `migrate` (rolling
back without following the guide), and that version wrote to a database from another version, which it
does not understand.

## Decision

1. **On starting in serverless, the app compares the database's journal with the migrations it ships
   with.** `checkMigrations` (`packages/db/src/migrate-check.ts`) reads the journal and calls the same
   comparison of `migrate-journal.ts` (`compareJournal`) that `runMigrations` uses. It adds
   `compareAtStart`, which adds a class: **pending** (a file the database does not have). For `migrate`
   a pending one is normal (it is what it is going to apply), so `compareJournal` never returns it and
   `runMigrations` is unchanged; the app that does not migrate does stop on it, because in serverless
   whoever publishes runs `migrate` first.
2. **It is read-only, and does not take the turn.** It sends **a single statement**, a `select` on
   `drizzle.__drizzle_migrations`, through the app's pool: without a transaction, without `set`, without
   `create`. That is why it works behind a connection intermediary in transaction mode, does not wait
   for whoever is migrating (the turn of ADR 0054 allows the journal to be read) and the connection it
   opens is the one the first request uses. While it runs, a `select` takes the database's weakest lock
   (`access share`), which only conflicts with something that drops or rewrites the table; there is no
   other lock. If the journal or its schema do not exist, the database was never migrated and everything
   is pending: it does not create them.
3. **"Does not serve" means the function does not start.** In `instrumentation-node.ts`, `register`
   waits for the check; if it does not match or could not be run, it writes the error and ends the
   process with code 1, like an invalid configuration. Next serves no request while `register` has not
   finished (it was tested: with the journal locked by another connection, a request that arrives with
   the port open receives no response, and none when the app dies either). The platform sees a function
   that dies on startup, with the message in its log.
   - **Why this rather than a 503 response to each request.** A gate in `proxy.ts` was rejected: it
     would keep the result in the instance (how long does a "does not match" stay valid? without a
     deadline it gets stuck, with a deadline it is a patch), it would have to check again on each
     request while it fails, and any path that bypasses the `proxy` would be left open. Ending the
     process needs no state or deadline: the following instance checks again, and as soon as the
     database and the files match, it starts on its own.
   - **What is lost:** visitors see the platform's error rather than a Mixto Lab one; the clear text is
     in the function's log.
4. **If it cannot be checked, it does not serve either.** A database that does not answer, a password
   that does not work or missing migration files give `MigrationCheckError`: it does not start "blind".
   Functions started while the database is down die and the platform launches them again. The wait for
   the database has a 10 s cap (see "Changes from the review").
5. **The error shows no secrets or the database's address.** The journal error was already built only
   from file names, dates and fingerprints (ADR 0061). The other (`MigrationCheckError`) does not copy
   the message of the original failure, because `pg`'s names the server and the port and that of reading
   files, the path: it only carries a short code (`ECONNREFUSED`, `28P01`). No other startup error is
   written as is: the log says it failed, without its text. There is a test of each path.
6. **Migrations travel with the app (ADR 0017).** Until now the app's build did not include the `.sql`
   files or the journal: the `MIGRATIONS_DIR` path points to the source code, which in the `standalone`
   output does not exist. `next.config.ts` makes the `*.sql` files and `meta/_journal.json` travel with
   it (`outputFileTracingIncludes`, without the schema snapshots), and the app looks for them from its
   working directory (`apps/web`, where `server.js` places itself): `../../packages/db/drizzle`. If they
   are not there, it does not start. It was tested with the `standalone` output copied to another
   folder.
7. **Server mode: nothing is compared on start (decision).** `compose.yaml`, `install.sh`, ADR 0016 and
   `server.md` were checked: `app` does not start until `migrate` finishes well
   (`service_completed_successfully`), and `migrate` compares with the turn taken, which is stricter
   than a bare read (ADR 0061). `install.sh` also stops the previous instances before migrating (ADR
   0064). A second comparison closes no gap of the path Mixto Lab supports. What it would cover is
   starting the app's image on its own, bypassing compose: that is not a supported path, and whoever did
   so also skipped the prior backup and the wait for `migrate`. **It is not for lack of the files:**
   with `outputFileTracingIncludes` the image already brings `packages/db/drizzle` inside the
   `standalone` output (besides `/app/drizzle`, which `ops/migrate.mjs` uses), so activating it in
   server mode is removing the `RUN_MODE` condition in `instrumentation-node.ts`. It is left out because
   it would add a new startup failure that installations do not have today (`pnpm dev` and the tests
   with an unmigrated database would stop starting) with no gain on the supported path. If server mode
   ever allows starting the app on its own, this gets revisited.

## What is assumed

- **The comparison runs once per instance, when it starts.** A function already alive (idle, or warm)
  does not compare again: if afterwards someone migrates the database to another version, that instance
  keeps writing until it dies. Closing the gap entirely (comparing on each request, or with a deadline)
  costs a query per request or is a time-limited patch, and step 4 of `docs/deployment/serverless.md`
  already asks to take the whole previous version out of service before migrating. It remains open as an
  issue.
- **The working directory is `apps/web`.** `server.js` of the `standalone` output does that on startup.
  A platform that runs the build another way and does not find the migrations, does not start (it fails
  on the safe side, with a message that says so).
- **The `.sql`s arrive without byte changes** (ADR 0061): `outputFileTracingIncludes` copies them
  as they are.

## What it costs

One query and reading the files (a few dozen rows and already computed fingerprints) for each new
instance; the connection is reused on the first request. The measurement is in the PR.

## How it is tested

- `packages/db/src/migrate-journal.test.ts`: `compareAtStart` and that `compareJournal` never
  returns pending ones.
- `packages/db/src/migrate-check.test.ts`, with a real database: up to date passes; with a newer
  migration, with a pending one, with an edited applied one (the first and the last) and unmigrated, it
  fails and says so; it does not take the turn (it finishes while another connection holds it) and only
  `access share` (`pg_locks`); it sends a single `select` statement and passes with a credential that
  can only read the journal; the errors contain no address, password, user, database or path.
- `apps/web/e2e/arranque-migraciones.spec.ts`, with the real `standalone` output in serverless mode:
  with a migration it does not know, with a pending one and with an edited one it ends with code 1, says
  why and does not open the port; while it compares it answers nothing; with the database up to date it
  serves.

## Changes from the review (2026-11-20)

A dedicated review (review PR on the branch). One serious finding, fixed, and one pending item from the
PR, now closed.

1. **The check waited for the database with no deadline (serious: it hung).** The app's pool has no
   connection deadline and the statement had none. With a database that receives the connection and does
   not answer (a stuck connection intermediary), or with the journal exclusively locked by another
   session, the `standalone` output stayed alive forever: the port open, no request served and nothing
   written in the log. It was reproduced with the built app and a server that accepts the connection and
   stays silent: at 45 s nothing had changed. Point 4 said "if it cannot be checked, it does not serve
   either", but that was only true when the database answered with an error.
   - **Fix:** `checkMigrations` has a single cap covering both connecting and reading
     (`MIGRATION_CHECK_TIMEOUT_MS`, 10 s). It is enforced outside `pg`, because a statement deadline of
     the driver does not cover the connection. When it expires it gives `MigrationCheckError` with code
     `TIMEOUT`, and the function ends with code 1 by the usual path.
   - **It is a deadline, and why that is acceptable here** (the robust-solution rule): nothing works
     "only if the database takes less than that". Its expiry lets nothing through: it means "could not
     be checked" and the app does not serve. There is no other way of bounding the wait for an outside
     system that does not answer.
   - **What is assumed and what happens if it fails:** that a healthy database answers a read of dozens
     of rows in less than 10 s (the PR measured 1 to 3 ms against a local Postgres; the review did not
     measure it again). A database that takes longer to wake up costs one failed start: that function
     dies with `TIMEOUT` and the next one finds it awake. A database that never answers in 10 s could
     not serve requests either. Nothing is lost or corrupted: the check only reads.
   - **What is left:** when the deadline expires while the journal is locked, the database session that
     waited for the lock keeps waiting until whoever holds it releases it (the database does not notice
     any sooner that the process died). It only happens if someone takes the journal with
     `access exclusive`, which nothing of Mixto Lab does: the migration turn is `exclusive` and lets
     reads through (ADR 0054).
   - Tests: `migrate-check.test.ts` (a read that never finishes; one that fails after the deadline has
     expired does not leave an unhandled rejection; a real server that accepts and stays silent, without
     host, port or password in the error) and a new case in the walkthrough
     `arranque-migraciones.spec.ts` with the real output. The four package tests fail without the fix.
2. **The unexpected error no longer comes "with no information at all".** The PR left this open. Now
   `app.migrations_check_failed` carries `errorClass` and `errorCode`. The class is the name of the
   class that built the error (a name from the code), not its `name` property, which can hold anything;
   both must match a strict format, and whatever does not is not written. There is a test with errors
   built to leak (name, code and class with the database's address).

What was checked and holds, with the `standalone` output built:

- **It serves no request.** With the journal locked, none of eight paths answered (`/api/health`,
  `/login`, `/setup`, `/`, the tasks entry point, a static file, the icon and `robots.txt`). Next does
  not call `register` during the build, and also waits for it on every path that does not go through its
  server (`route-module.js`) and before the `proxy` (`web/adapter.js`); checked by reading the code of
  Next 16.4.6.
- **Read-only.** With an empty database it says "pending" and creates neither the schema nor the table. With a
  role that can only read the journal, it passes, and the database's writes do not change.
- **Nothing is retained after a failure.** With the database down it ends with 1; with the database
  back, the next instance starts and leaves a single idle connection.
- **The migrations in the output** are those of `packages/db/drizzle`, byte for byte, with their
  journal, and nothing else of `packages/db`. The output copied to another folder and started from
  another directory compares with its own (`server.js` changes to its folder); without them, it does not
  start.
- **Server mode.** `install.sh` stops `app` and the scheduler before migrating, and `app` waits for
  `migrate`. No supported path was found where it serves without having waited.

Minor ones that remain for an issue (list in the review PR): the log event is called
`app.migrations_mismatch` also when it could not be checked; Node's TLS codes exceed 20 characters and
`MigrationCheckError` discards them; with `next start` from the repository it compares with the
repository's files, which are those of the build only while the repository does not change after
building; and the guide does not say that each request to a mismatched version launches a new function,
with its own connection.

## For the tasks that follow

- Any new file the app reads from the repository at run time has to travel with the output
  (`outputFileTracingIncludes`): the source code path does not exist in the build.
- A new class of difference between the database and the files goes in `migrate-journal.ts`, with its
  text and its advice. If only the app that does not migrate wants it, it goes in `compareAtStart`, not in
  `compareJournal`.
- A new startup error that touches the database is not logged with the original message: it uses a short
  code, like `MigrationCheckError`.
