# 0065. The serverless app compares the database with its migrations on start

Date: 2026-11-20. Status: accepted, reviewed. Fix (N2), which comes out of "What remains
open" of another change and of its review (ADR 0061, "What is assumed"). It touches a sensitive route
(`packages/db/src/migrate*`): it carries a review of its own. What is marked as a proposal was not asked for.

## What was happening

Since ADR 0061, `runMigrations` fails if the database brings a migration the files do not have,
and in server mode the app does not start until `migrate` finishes (ADR 0016). In serverless the app
does not migrate: whoever publishes does. Publishing a previous version without running `migrate` (going back
without following the guide) was checked by nobody, and that version wrote on a database of another version,
which it does not understand.

## Decision

1. **On starting in serverless, the app compares the database's journal with the migrations it brings.**
   `checkMigrations` (`packages/db/src/migrate-check.ts`) reads the journal and calls the same
   comparison of `migrate-journal.ts` (`compareJournal`) that `runMigrations` uses. It adds
   `compareAtStart`, which adds a class: **pending** (a file the database does not have). For
   `migrate` a pending one is normal (it is what it is going to apply), so `compareJournal` never
   returns it and `runMigrations` stays the same; the app that does not migrate does stop it, because in
   serverless whoever publishes runs `migrate` first.
2. **It is read-only, and does not take the turn.** It sends **a single statement**, a `select` on
   `drizzle.__drizzle_migrations`, through the app's pool: without a transaction, without `set`, without
   `create`. That is why it works behind a connection intermediary in transaction mode, does not
   wait for whoever migrates (the turn of ADR 0054 allows the journal to be read) and the connection it opens is the
   one the first request uses. A `select` takes while running the weakest lock of the database
   (`access share`), which only clashes with whoever deletes or rewrites the table; there is no other lock.
   If the journal or its schema do not exist, the database was never migrated and everything is pending: it does not create it.
3. **"Does not serve" = the function does not start.** In `instrumentation-node.ts`, `register` waits for the
   check; if it does not match or could not be done, it writes the error and ends the process with
   code 1, like an invalid configuration. Next serves no request while
   `register` has not finished (it was tested: with the journal locked by another connection, a request that
   arrives with the port open receives no response, and on the app dying, neither). The platform sees
   a function that dies on starting and the message stays in its log.
   - **Why so and not a 503 response on each request.** A gate in
     `proxy.ts` was discarded: it would keep the result in the instance (how long is a "does not match" worth?: without a deadline
     it stays stuck, with a deadline it is a patch), would have to check again on each request
     while it fails, and a path that does not go through the `proxy` would be left open. Ending the process
     needs no state or deadline: the following instance checks again, and as soon as the database and
     the files match, it starts by itself.
   - **What is lost:** whoever visits sees the platform's error, not one of Mixto Lab; the clear
     text is in the function's log.
4. **If it cannot be checked, it does not serve either.** The database that does not answer, a password that does not work or
   migration files that are not there, give `MigrationCheckError`: it does not start "blind". The
   functions born while the database is down die and the platform launches them again.
   The wait for the database has a 10 s cap (see "Changes from the review").
5. **The error shows no secrets or the database's address.** That of the journal was already built only with
   file names, dates and fingerprints (ADR 0061). The other (`MigrationCheckError`) does not copy the
   message of the original failure, because `pg`'s names the server and the port and that of
   reading files, the path: it only carries a short code (`ECONNREFUSED`, `28P01`). Any
   other start error is not written as is: it is written that it failed, without its text. There is a test
   of each path.
6. **Migrations travel with the app (ADR 0017).** Until now the app's build did not
   bring the `.sql` or the journal: the `MIGRATIONS_DIR` path points to the source code, which in the
   `standalone` output does not exist. `next.config.ts` asks that the `*.sql` and
   `meta/_journal.json` travel (`outputFileTracingIncludes`, without the schema snapshots), and the app
   looks for them from its working directory (`apps/web`, where `server.js` places itself):
   `../../packages/db/drizzle`. If they are not there, it does not start. It was tested with the `standalone` output
   copied to another folder.
7. **Server mode: it is not compared on start (decision).** `compose.yaml`, `install.sh`,
   ADR 0016 and `server.md` were looked at: `app` does not start until `migrate` finishes well
   (`service_completed_successfully`), and `migrate` compares with the turn taken, which is stricter
   than a loose read (ADR 0061). `install.sh` also stops the previous instances
   before migrating (ADR 0064). A second comparison closes no gap of the
   path Mixto Lab supports. What it would cover is starting the app's image alone, without going
   through the compose: that is not a supported path, and whoever did so also skipped the previous
   backup and the wait for `migrate`. **It is not for lack of the files:** with
   `outputFileTracingIncludes` the image already brings `packages/db/drizzle` inside the
   `standalone` output (besides `/app/drizzle`, which `ops/migrate.mjs` uses), so activating it in server
   mode is removing the `RUN_MODE` condition in `instrumentation-node.ts`. It is left out
   because it adds a new failure to the start of an installation that today does not have it (`pnpm dev` and
   the tests with an unmigrated database would stop starting) in exchange for nothing on the supported
   path. If some day server mode admits starting the app alone, it is looked at again.

## What is assumed

- **It is compared once per instance, at birth.** A function already alive (idle, or
  warm) does not compare again: if afterwards someone migrates the database to another version, that instance
  keeps writing until it dies. Closing it entirely (comparing on each request, or with a
  deadline) costs a query per request or is a patch with a date, and step 4 of
  `docs/deployment/serverless.md` already asks to take the whole previous version out of service before
  migrating. It remains open as an issue.
- **The working directory is `apps/web`.** `server.js` of the `standalone` output does that on
  starting. A platform that runs the build another way and does not find the
  migrations, does not start (it fails on the safe side, with a message that says so).
- **The `.sql`s arrive without byte changes** (ADR 0061): `outputFileTracingIncludes` copies them
  as they are.

## What it costs

One query and reading the files (a few dozen rows and already computed fingerprints) for
each instance born; the connection is reused on the first request. The measurement is in the
PR.

## How it is tested

- `packages/db/src/migrate-journal.test.ts`: `compareAtStart` and that `compareJournal` never
  returns pending ones.
- `packages/db/src/migrate-check.test.ts`, with a real database: up to date passes; with a
  newer migration, with a pending one, with an applied and edited one (the first and the last) and unmigrated,
  it fails and says so; it does not take the turn (it finishes while another connection holds it) and only `access
share` (`pg_locks`); it sends a single `select` statement and passes with a credential that can only
  read the journal; the errors bring no address, password, user, database or path.
- `apps/web/e2e/arranque-migraciones.spec.ts`, with the real `standalone` output in serverless
  mode: with a migration it does not know, with a pending one and with an edited one it ends with
  code 1, says why and does not open the port; while it compares it answers nothing; with the database up
  to date it serves.

## Changes from the review (2026-11-20)

A review of its own (review PR on the branch). One serious finding, fixed, and one
pending item of the PR that was closed.

1. **The check waited for the database without a deadline (serious: it hung).** The app's pool has no
   deadline for connecting and the statement had none. With a database that receives the connection
   and does not answer (a stuck connection intermediary), or with the journal taken whole by another
   session, the `standalone` output stayed alive forever: the port open, no request
   served and nothing written in the log. It was reproduced with the built app and a server that
   accepts the connection and stays silent: at 45 s it was the same. Point 4 said "if it cannot be
   checked, it does not serve either", but that was only true when the database answered with an error.
   - **Fix:** `checkMigrations` has a cap for everything, connecting and reading
     (`MIGRATION_CHECK_TIMEOUT_MS`, 10 s). It goes outside `pg`, because a statement deadline
     of the driver does not cover the connection. On expiring it gives `MigrationCheckError` with code `TIMEOUT`,
     and the function ends with code 1 by the usual path.
   - **It is a deadline, and why it holds here** (rule of the robust solution): nothing works "only if
     the database takes less". Its expiring lets nothing through: it is "it could not be checked" and the app does not
     serve. There is no other way of bounding the wait for an outside system that does not answer.
   - **What is assumed and what happens if it fails:** that a healthy database answers a read of dozens of
     rows in less than 10 s (the PR measured 1 to 3 ms against a local Postgres; the review did not
     measure it again). A database that takes longer to wake costs a
     failed start: that function dies with `TIMEOUT` and the following one finds it awake. A
     database that never answers in 10 s could not serve requests either. Nothing is lost or
     corrupted: the check only reads.
   - **What is left:** on the deadline expiring with the journal taken, the database session that waited
     for the lock keeps waiting until whoever holds it releases it (the database does not notice earlier that the
     process died). It only happens if someone takes the journal with `access exclusive`, which nothing of
     Mixto Lab does: the migration turn is `exclusive` and lets reads through (ADR 0054).
   - Tests: `migrate-check.test.ts` (a read that never finishes; one that fails after
     the deadline expired does not leave an unhandled rejection; a real server that accepts and stays silent,
     without host, port or password in the error) and a new case in the walk
     `arranque-migraciones.spec.ts` with the real output. The four of the package fail without the
     fix.
2. **The unexpected error is no longer left "without any datum".** The PR left it open. Now
   `app.migrations_check_failed` carries `errorClass` and `errorCode`. The class is the name of the
   class that built the error (a name from the code), not its `name` property, which is any
   datum; both go through a strict form and what does not meet it is not written. There is a
   test with errors built to leak (name, code and class with the database's address).

What was checked and holds, with the `standalone` output built:

- **It serves no request.** With the journal locked, none of eight paths answered
  (`/api/health`, `/login`, `/setup`, `/`, the tasks entry point, a static file, the
  icon and `robots.txt`). Next does not call `register` on building, and waits for it also on each
  path that does not go through its server (`route-module.js`) and before the `proxy` (`web/adapter.js`);
  read in the code of Next 16.4.6.
- **Read-only.** With an empty database it says "pending" and creates neither the schema nor the table. With a
  role that can only read the journal, it passes, and the database's writes do not change.
- **Nothing kept from a failure.** With the database down it ends with 1; with the database back, the
  following instance starts and leaves a single connection, idle.
- **The output's migrations** are those of `packages/db/drizzle`, byte for byte, with their journal,
  and nothing else of `packages/db`. The output copied to another folder and started from another directory
  compares with its own (`server.js` changes to its folder); without them, it does not start.
- **Server mode.** `install.sh` stops `app` and the scheduler before migrating, and `app` waits for
  `migrate`. No supported path was found where it serves without having waited.

Minor ones that remain for an issue (list in the review PR): the log event is called
`app.migrations_mismatch` also when it could not be checked; Node's TLS codes exceed
20 characters and `MigrationCheckError` discards them; with `next start` from the repository it
compares with the repository's files, which are those of the build only while the
repository does not change after building; and the guide does not say that
each request to a version that does not match launches a new function, with its connection.

## For the tasks that follow

- A new file the app reads from the repository at run time has to travel with the
  output (`outputFileTracingIncludes`): the source code path does not exist in the build.
- A new class of difference between the database and the files goes in `migrate-journal.ts`, with its
  text and its advice. If only the app that does not migrate wants it, it goes in `compareAtStart`, not in
  `compareJournal`.
- A new start error that touches the database is not written with the original message: it uses a
  short code, like `MigrationCheckError`.
