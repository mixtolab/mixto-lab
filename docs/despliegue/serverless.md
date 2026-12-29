# Installing in serverless mode

The same version of the code that runs in server mode, on a platform of functions that are born and
die with each request, with no disk and no resident process. Only the environment variables change.
The reasoning behind it is in [ADR 0017](../adr/0017-despliegue-en-modo-serverless.md).

This guide names no platforms: it says what the one you choose has to offer. Examples for a specific
platform, when there are any, go in `deploy/examples/`.

## What the platform has to offer

| Piece                  | What Mixto Lab needs                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| The app                | Building and serving a standard Next.js app with Node 24                                                     |
| Configuration database | Managed Postgres 16 or later, with a connection pooler in transaction mode                                   |
| Files                  | Storage that speaks the S3 protocol                                                                          |
| Scheduler              | Something that calls the app over HTTP every minute, with a header of its own                                |
| Duration of a request  | At least 60 seconds for the tasks endpoint; more if there are long queries (see below)                       |
| Environment variables  | Project variables, loaded into every function                                                                |
| Requester's address    | That it puts the network address of whoever makes each request in a header, and that nobody can overwrite it |
| Work after responding  | Only if email is configured: letting what the app schedules after responding finish                          |

## Steps

1. **Database.** Create the database in the managed Postgres. Write down two addresses: the
   connection pooler's (for the app) and a direct one (to migrate).
2. **Files.** Create a bucket in the S3 storage and keys that can only use that bucket.
3. **Variables.** Load into the project the ones in
   [`deploy/serverless/serverless.env.example`](../../deploy/serverless/serverless.env.example),
   with `DATABASE_URL` pointing at the pooler (with `?sslmode=verify-full`: the app does not start
   if the database connection is not encrypted and verified, except towards this machine or a server
   in `PLAINTEXT_NETWORKS`; see [How each connection
travels](../instalacion.md#how-each-connection-travels)) and new random secrets. The app refuses
   to start if one is missing or if the combination does not work without a disk (for example
   `FILES_DRIVER=disk` or `CACHE_DRIVER=memory` with `RUN_MODE=serverless`), and the message names
   the variable. **Keep the `MASTER_KEY` apart.** `CLIENT_IP_HEADER` is required in this mode (see
   [The requester's address](#the-requesters-address)). If the cache goes in a Redis instead of the
   database (`CACHE_DRIVER=redis` and `REDIS_URL`), it works the same in this mode: see [Caching in
Redis](../instalacion.md#caching-in-redis-optional). Use `rediss://`, which is the norm for
   another machine; with `redis://` the app does not start except towards this machine or a server
   in `PLAINTEXT_NETWORKS` ([ADR 0131](../adr/0131-redis-sin-cifrar-solo-donde-se-declara.md)). Each
   function opens its own connection when it uses the cache and cuts it off on a timeout if Redis
   does not answer.
4. **Migrate.** Before publishing each version, from the publishing process or from your machine,
   with the **direct** address.

   **When upgrading, before you migrate, take the previous version entirely out of service**: the
   platform must no longer serve it (no gradual rollout, and no two versions serving at once), no
   preview or copy of that version may use this database, and the scheduler must not call in the
   meantime. In the version in which each file connection got its own tables ([ADR
0064](../adr/0064-archivos-cada-conexion-con-sus-tablas.md)) this is mandatory: a function on the
   previous version keeps loading into the workspace's previous location and can leave two copies of
   a table with no way to know which one counts, or delete the row of a table the connection is
   still reading. How to check: **on the platform**, that no previous version is published or
   receives traffic. Asking the database who is connected does not help here: the app comes in
   through the pooler, and the database sees the pooler and not each function. If one was left
   anyway, the queue says so (`materialization.legacy_reappeared` in the log); what to do is in the
   [installation guide](../instalacion.md#if-the-queue-reports-a-leftover-old-instance).

   If the version brings new migrations, back up the database first: it is what lets you go back
   (see "Going back to the previous version"):

   ```
   pnpm install --frozen-lockfile
   DATABASE_URL=<direct address> pnpm --filter @mixto/db db:migrate
   ```

   The direct address also carries `?sslmode=verify-full`: it is the password that can change the
   schema, and the command does not connect to another machine unencrypted.

   Migrating takes a turn in the database so that two migrations do not step on each other. If the
   migrating process dies, the database releases that turn only if the connection is direct: with a
   pooler in between, the database sees the pooler, which is still alive (ADR 0054). Hence the
   direct address.
5. **Publish.** The platform builds with `pnpm --filter @mixto/web build` from the root of the
   repository (or the equivalent command it asks for) and serves `apps/web`.
6. **Scheduler.** Have something call this every minute:

   ```
   POST https://bi.example.test/api/internal/tick
   Authorization: Bearer <TICK_SECRET>
   ```

   The platform's own scheduler works if it lets you set that header, or
   [`deploy/scheduler.mjs`](../../deploy/scheduler.mjs) running anywhere with Node 24
   (`TICK_URL=… TICK_SECRET=… node deploy/scheduler.mjs`), or any system's cron with
   `node deploy/scheduler.mjs --once`. If you copy it out of the repo, that file and
   [`llamado-directo.mjs`](../../deploy/llamado-directo.mjs) go together: without the second one it
   does not start.
7. Open `https://bi.example.test/setup` and create the owner.

## How to know it worked

- `https://bi.example.test/api/health` answers `"status":"ok"` and, one minute after the scheduler's
  first call, `"masterKey":"ok"` and a date in `heartbeat.lastSucceededAt`.
- That date moves forward one minute every minute. If it falls behind, the scheduler is not calling.
  If the platform only lets you schedule once a day, the heartbeat leaves one run a day: it works,
  but tasks run at that pace.

## Security headers

The app sets its security headers on every response: the content security policy with a new nonce
per request, `nosniff`, the referrer policy and, if `APP_URL` is https, HSTS ([ADR
0058](../adr/0058-cabeceras-de-seguridad-y-politica-de-contenido.md)). On the platform:

- **Do not add another content security policy** or change these headers. Two policies add up, and
  one without each response's nonce blocks the app's scripts.
- **`APP_URL` with `https://`**: HSTS depends on it, and so do cookies with `Secure` and `__Host-`.
- If the platform serves `/_next/static/` without going through the app, those files carry the
  platform's headers and not the app's. They are the build's scripts and styles; everything else
  does go through the app.

## What changes compared with server mode

- **The duration of the tasks call.** The call answers when the tasks it took finish. The heartbeat
  takes less than a second; the hourly cleanup can take longer when there is a lot to delete (its
  limit is five minutes). If the platform cuts the function off earlier, that run stays open and the
  next call closes it as failed once its limit passes: it is never left as successful, and the
  cleanup runs again the following hour. 60 seconds is enough for the installation's tasks; long
  queries need more (next point).
- **Long queries.** They are requested with `POST /api/w/<workspace>/queries/jobs` and taken by the
  tasks call, so in serverless they start on the scheduler's next call (up to one minute with the
  platform's; 20 seconds with `deploy/scheduler.mjs`). A source that can launch jobs on its own
  (`async_jobs`) finishes over several short calls, a few seconds each, however long it takes. One
  that cannot (Postgres) runs entirely inside the call that takes it: that call has to be able to
  last as long as the query does, up to `QUERY_JOB_TIMEOUT_SECONDS` (900 s by default). If the
  platform cuts the function off earlier, the query is left failed as interrupted and is not
  launched again by itself. Each long query of this kind occupies one call: with the four in flight
  that `deploy/scheduler.mjs` allows, the fifth one waits, and so does the heartbeat. ADR 0034 notes
  this for the load test.
- **Threads for the shapes (ADR 0175).** A page's shapes run in threads (`worker_threads`) of the
  same function: how many, and with how much memory each, comes from `INSTALLATION_SIZE` (1 of 256
  MiB for small, 2 of 1024 MiB for the others), or from `SHAPE_WORKERS` and
  `SHAPE_WORKER_MEMORY_MB`; so does what the rows of the shape requests in progress can take up (96
  MiB for small, 768 for the others, or `SHAPE_ROWS_MB`). The platform has to allow creating threads
  in the Node environment (all those that run full Node do; an "edge" environment does not). If it
  does not allow them, the shapes are not computed and the request fails with an internal error
  (`shape_worker_failed`): it does not fall back to the function's own thread, because a heavy shape
  would leave the function unresponsive for several seconds. The function's memory has to be enough
  for the app and for those threads when a shape is heavy.
- **Connections.** Each function opens at most `DATABASE_POOL_MAX` connections with the app's user,
  and at most as many again to read the materialization store (below): double in total. With many
  functions at once, the pooler is what keeps the database from running out.
- **The materialization store (ADR 0033).** The database user has to be able to create roles
  (`CREATEROLE`; managed Postgres services usually grant it to the main user). The app creates one
  read role per file connection (ADR 0064), and that role signs in with its own password at the
  **same address** as `DATABASE_URL`: the pooler has to let through users that are not written in
  its configuration, asking the database about them (what some call an "auth query" or passthrough
  mode). If it does not let them through, everything else works and the store answers that it is
  unavailable. The store sets nothing when it connects, only inside each transaction, so it works in
  transaction mode. Across all the read roles, each function opens at most `DATABASE_POOL_MAX`
  connections (ADR 0045), and they close by themselves after ten seconds without use. When that
  limit is full, the next query waits its turn for up to ten seconds; if nobody releases a
  connection, it fails as "the source could not be reached" and the log has "The store has no free
  connections". A paused function keeps its idle connections until it wakes up, just like the app's.
- **Backups.** There is no backup service: use the managed Postgres's own backups and the S3
  storage's versioning. For a backup of your own in the same format as server mode, from any machine
  with Docker:

  ```
  docker run --rm -e PGPASSWORD=<password> -v "$PWD:/out" postgres:16.16-alpine \
    pg_dump --format=custom --no-owner --no-privileges -h <direct server> -U <user> \
    -d <database> -f /out/database.dump
  ```

  That file contains the entire database unencrypted: keep it where only whoever administers the
  installation can read it.
- **Recovering a password when nobody can do it from the screen.** There is no machine to log in to:
  the console command runs from a machine with the code, with the installation's variables:

  ```
  DATABASE_URL=<either of the two addresses> APP_URL=https://bi.example.test \
    pnpm -s --filter @mixto/web reset-link ana@example.test
  ```

  It writes only the link, which works once and lives for 30 minutes. Details in the [installation
guide](../instalacion.md#when-nobody-can-create-the-link-the-console-command).

## The requester's address

In serverless mode the app **does not start without `CLIENT_IP_HEADER`** ([ADR
0133](../adr/0133-nadie-sin-cuenta-frena-las-dos-entradas.md)). Its value is the name of the header
in which the platform puts the network address of whoever makes each request. Each platform has its
own; look it up in its documentation. It has to be one the platform itself writes on every request,
over whatever the browser sends: if it lets through the one the requester sends, anyone can make up
a different address for each request. If the platform appends addresses to a list (as
`x-forwarded-for` does), also put its proxies' addresses in `TRUSTED_PROXIES`.

Without that address, a single source, with no account and without knowing any email, could block
both of the installation's sign-ins at once: by using up everyone's limit for provider sign-in and
by filling each function's password queue. With it, each address uses up only its own quota: 30
password sign-in attempts, 20 failed provider callbacks and 30 unfinished provider starts every 15
minutes (see [Rate limits](../instalacion.md#rate-limits)).

If a request arrives without the header (the platform did not set it), provider sign-in counts it
together with all the others that lack it, in a single quota, and the log reports
`auth.address_unresolved`. If you see that notice often, the configured header is not the one the
platform sets.

**If you already have an installation in serverless mode and are upgrading to this version:** set
`CLIENT_IP_HEADER` in the project's variables **before** publishing. Without it the new function
does not start: it exits with code 1 and its log says
`CLIENT_IP_HEADER is required when RUN_MODE=serverless`. Nothing saved is lost or changed; the
previous version keeps serving until you publish one that starts. Open sessions remain valid.

## What the app checks when it starts

First of all, the configuration: if a variable is missing or a combination does not work in this
mode (empty `CLIENT_IP_HEADER`, files on disk, in-memory cache), the function exits with code 1 and
the log names the variable.

In serverless mode the app does not migrate (whoever publishes does, step 4), so when each function
is born it **compares the database's journal with the migrations its version includes** ([ADR
0065](../adr/0065-la-app-serverless-compara-la-base-al-arrancar.md)). If they do not match, the
function exits with code 1 and writes to its log the same error `db:migrate` gives; it serves no
request. They do not match when:

- the database has a migration this version does not have (a newer version migrated it);
- an already applied migration has different SQL from its file (it was edited);
- a migration of this version has not been applied: **you did not run `db:migrate` before
  publishing**;
- the database was never migrated.

It also exits if it cannot check: the database does not answer, the password is wrong, or the build
does not include the migrations. The message does not contain the database's address or passwords,
only a short code (`ECONNREFUSED`, `28P01`, `TIMEOUT`). The platform sees a function that dies on
start, and visitors see the platform's error, not a Mixto Lab one: the clear text is in the
function's log.

The check waits for the database for **10 seconds at most**, between connecting and reading. If the
database accepts the connection and does not answer (a stuck pooler, a database that is waking up),
the function exits with `TIMEOUT` instead of waiting silently. With a database that takes longer
than that to wake up, the first function dies and the next one finds it awake.

What the check does: a single read of the journal through the connection pooler. It does not take
the migration turn, does not write and creates nothing. What it does not do: if the database changes
**after** a function was born (someone migrates while that function is still alive), that function
does not compare again. That is why step 4 asks you to take the whole previous version out of
service before migrating.

The build carries the migrations along with the app (`packages/db/drizzle` inside the output). If
your platform packages the app differently and leaves them out, the function does not start and says
so.

## Going back to the previous version

Migrations only go forward, and what the new version saved stays in its format: the previous version
cannot open it. Going back means **restoring the database backup from before the migration** and
only then publishing the previous version. There is no option to skip the check ([ADR
0061](../adr/0061-comparar-las-huellas-de-las-migraciones-aplicadas.md)).

If you only publish the previous version again (one that already includes this check; the ones
before it do not), the app **does not start**: when each function is born it compares the database
with the migrations its version includes (see "What the app checks when it starts" above), sees that
the database has a migration that version does not have, writes the error to the function's log and
exits. It serves no request and writes nothing to the database. Even so, do not use it as a way of
going back: the migration step is still what tells you before publishing (`db:migrate` ends with an
error, names the migration and applies nothing).

The procedure, tested against a test Postgres with these same commands:

1. **Before migrating to the new version, a backup.** The managed Postgres's, or one of your own
   with the command in "Backups" above (`pg_dump --format=custom --no-owner --no-privileges`).
2. **To go back, stop writing to the database.** Whatever is saved from here on is lost: take the
   app out of service in whatever way the platform allows.
3. **Restore the backup into an empty database.** A new database, or the same one after dropping it
   and creating it again. With a backup of your own:

   ```
   docker run --rm -e PGPASSWORD=<password> -v "$PWD:/in" postgres:16.16-alpine \
     pg_restore --exit-on-error --no-owner --no-privileges -h <direct server> -U <user> \
     -d <empty database> /in/database.dump
   ```

   Do not restore on top of the database the new version left. As the command stands, `pg_restore`
   refuses, because what it wants to create already exists (`schema "drizzle" already exists`). And
   forcing it with `--clean` is worse: the tables the new version created remain, next to a journal
   that says they were not applied, and step 4 passes anyway, without noticing.
4. **Run the previous version's migration, with its code and the direct address:**

   ```
   DATABASE_URL=<direct address> pnpm --filter @mixto/db db:migrate
   ```

   It has to finish successfully (`db.migrated`). If it refuses, the database is not the one from
   the backup: do not publish.
5. **Only then publish the previous version**, with `DATABASE_URL` pointing to that database if it
   is a new one.

Whatever was saved between the migration and going back is lost. Files are not in the database
backup: the S3 storage's versioning covers them.

What has not been tested: restoring with the managed Postgres's own backup, which depends on each
platform. The same applies: the database has to end up as it was before migrating, and step 4
confirms it.
