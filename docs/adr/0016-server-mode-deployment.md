# 0016. Deployment in server mode and daily backup

Phase and task: F0 · 14

Date: 2026-11-17. Status: accepted. Task 14 of F0.

## Decision

- **Everything in `deploy/server`, brought up with one command** (`./install.sh <dirección>`). The first
  time, it creates `.env` with random secrets taken from `/dev/urandom` (the machine does not need
  `openssl` or Node); after that, it updates. All it needs is Docker and Docker Compose. What it is
  given the first time (address, ports, backup time, a key brought from another installation) is checked
  before writing `.env`: a bad value is rejected, naming its variable.
- **One image for everything** (`deploy/server/Dockerfile`): the app built as a standalone Next.js
  server, the migration in a single file (`node ops/migrate.mjs`, built with esbuild from
  `packages/db/src/cli/migrate.ts`) and the scheduler (`node ops/scheduler.mjs`). It runs as the `node`
  user, not as administrator. The base image can be changed with `NODE_IMAGE` (your own registry, or one
  carrying the certificate authority of the installation's network).
- **Compose services:** `db` (Postgres 16), `migrate` (runs and exits; the app waits for it to finish
  successfully), `app` with `INSTANCE_COUNT` instances (two by default), `proxy` (Caddy), `scheduler`
  and `backup`. Only the proxy publishes ports.
- **Caddy in front:** HTTPS with an automatic certificate for a public name, or with its own authority
  (`TLS_MODE=internal`) for internal networks and tests. It rotates among the instances it finds by name
  on the internal network, looking every 10 seconds: adding instances does not require touching its
  configuration. It sets `X-Real-IP` to the client's address, overwriting whatever the request brings,
  and the app reads it from there (`CLIENT_IP_HEADER=x-real-ip`).
- **The task entry point is not exposed to the internet.** Caddy returns 404 for `/api/internal/*` on
  the public site and offers a port only on the internal network, through which the scheduler calls.
- **A minimal scheduler of our own** (`deploy/scheduler.mjs`, Node with no dependencies): it calls every
  20 seconds, with up to four calls in progress. That way it gets at least two calls every minute and
  both instances receive calls; the row lock of task 12 leaves one run per turn. The same file serves as
  the external scheduler in serverless mode. It does not follow redirects: the secret only travels to
  the configured address.
- **Daily backup with `pg_dump`** in a separate service on the Postgres image (same version as the
  database), from `BACKUP_TIME` in the `BACKUP_TIMEZONE` zone. Each backup is a folder with the database
  (Postgres's own format), the installation's files without the temporary ones, a summary (app version
  and last applied migration) and `SHA256SUMS`. It is built under a different name and renamed at the
  end. They are kept for 14 days; labeled ones are never deleted automatically. They go to a folder on
  the machine (`deploy/server/backups`), so that copying them elsewhere is just copying a folder.
- **A failed backup is never left looking good.** Any failing step stops the backup, deletes the
  half-built folder and exits with an error. Each backup runs in its own process and never inside a
  shell `if`, because there `set -e` stops working (see "Review").
- **The day's backup does not depend on an exact minute.** It is made on the first check from
  `BACKUP_TIME` onwards: if the machine or the service was stopped at that time, when it comes back. The
  day is recorded only when it succeeds; if it fails, it is retried every ten minutes.
- **The master key is not in the backup.** Neither is `.env`. The backup is not encrypted and contains
  the whole database (emails, password hashes, sessions): the backups folder and each backup are
  readable only by whoever administers the machine (700 and 600).
- **Updating stops the app.** `./install.sh` on an existing installation (running or stopped) stops the
  app and the scheduler, takes a backup labeled `antes-de-actualizar` and only then builds, migrates and
  starts. If that backup fails, it does not update. No old instance writes to an already migrated
  database (ADR 0005).
- **`/api/health`** (it was in F0's table of routes without a task): database, key check (ADR 0019) and
  date of the last successful heartbeat. It returns 503 if the database does not respond or the key does
  not open what is saved. It is public: it does not reveal versions, names or quantities. The image's
  health check uses it.
- **Cleanup of temporary files on disk.** A write cut off by a crash left its temporary file in `.tmp`
  (noted by the review of task 12). The disk store adds `prune(antes)`, optional in the contract, and
  the hourly cleanup deletes files more than a day old.

## Proposals that were not asked for

Defaults chosen while building, for the team to decide: two instances by default; Caddy with discovery
by name; `X-Real-IP`; the 404 for `/api/internal/*` from outside; calling every 20 seconds; backup at
03:00 UTC kept for 14 days; backups in a folder on the machine and not in the file store; stopping the
app to update; `/api/health` with those fields and its 503; the cleanup of temporary files; esbuild as
the build tool of `@mixto/db`.

From the review: making the day's backup on coming back if it could not be made on time, and retrying
every ten minutes if it fails; backup permissions only for the administrator; rejecting, at install
time, an address with a port and other bad values; having the scheduler not follow redirects.

## Review

The review (2026-11-18) found that a backup whose database copy had failed was published as good, with
an empty database and checksums that matched, and that the update went ahead believing it had something
to go back to. The cause: the backup ran inside an `if`, and there the shell does not stop at a failing
command even with `set -e` on. The rule for every script in `deploy/`: anything that must stop on
failure is never called from an `if`, an `||` or an `&&`; it is run directly or in a separate process.

## How it is tested

- `deploy/scheduler.test.mjs` (runs in "Tests" and in "Agnosticism rule"): configuration, the call with
  the secret, failures, that it does not follow redirects, that it does not pile up listeners and that
  it never writes out the secret.
- `deploy/backup.test.mjs` (runs in the same two jobs): it really runs `backup.sh` with `pg_dump`,
  `psql` and the clock replaced by test doubles. A complete backup with its checksums and permissions; a
  failed one is not published; the daily one is made once a day even if no check falls on the exact
  minute, is not made before the time and is retried if it fails; old daily backups are deleted and
  labeled ones are not. Also the syntax of the three scripts.
- `apps/web/src/deploy-config.test.ts`: the variables the compose file gives the app pass the
  configuration validation, and name only variables the app knows.
- Tests of the temporary-file cleanup and of `/api/health` against real Postgres.
- A manual walkthrough recorded in the F0 log: one-command installation on a machine with Docker and
  nothing from Mixto Lab, HTTPS, two instances, one heartbeat run per minute with calls reaching both at
  once, a backup at the scheduled time and an update with its backup.
