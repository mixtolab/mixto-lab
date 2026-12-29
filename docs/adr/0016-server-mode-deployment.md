# 0016. Deployment in server mode and daily backup

Date: 2026-11-17. Status: accepted. Task 14 of F0.

## Decision

- **Everything in `deploy/server`, brought up with one command** (`./install.sh <dirección>`). The first
  time it creates `.env` with random secrets taken from `/dev/urandom` (it does not ask for `openssl` or Node on the
  machine); the following times, it updates. It only asks for Docker and Docker Compose. What it is given the
  first time (address, ports, backup time, key brought from another installation) is
  checked before writing `.env`: a badly set value is rejected naming its variable.
- **One image for everything** (`deploy/server/Dockerfile`): the app built as a standalone Next.js
  server, the migration in a single file (`node ops/migrate.mjs`, built with esbuild from
  `packages/db/src/cli/migrate.ts`) and the scheduler (`node ops/scheduler.mjs`). It runs with the
  `node` user, not as administrator. The base image can be changed with `NODE_IMAGE`
  (a registry of one's own or one with the certificate authority of the installation's network).
- **Compose services:** `db` (Postgres 16), `migrate` (runs and ends; the app waits for it to
  end well), `app` with `INSTANCE_COUNT` instances (two by default), `proxy` (Caddy),
  `scheduler` and `backup`. Only the proxy publishes ports.
- **Caddy in front:** HTTPS with an automatic certificate for a public name, or with its own
  authority (`TLS_MODE=internal`) for internal networks and tests. It distributes in turns among the
  instances it finds by name on the internal network, every 10 seconds: adding instances does not
  require touching its configuration. It puts `X-Real-IP` with the address of whoever asks, stepping on what
  the request brings, and the app reads it from there (`CLIENT_IP_HEADER=x-real-ip`).
- **The task entry point does not go out to the internet.** Caddy answers 404 to `/api/internal/*`
  on the public site and offers a port only for the internal network, through which the
  scheduler calls.
- **A minimal scheduler of its own** (`deploy/scheduler.mjs`, Node without dependencies): it calls every 20
  seconds, with up to four calls in progress. That way each minute it receives at least two calls and
  both instances receive calls; the row lock of task 12 leaves one run per
  turn. The same file serves as the external scheduler of serverless mode. It does not follow
  redirects: the secret only travels to the configured address.
- **Daily backup with `pg_dump`** in a separate service on the Postgres image (same
  version as the database), from the time `BACKUP_TIME` in the zone `BACKUP_TIMEZONE`. Each backup
  is a folder with the database (Postgres's own format), the installation's files without
  the temporary ones, a summary (app version and last applied migration) and `SHA256SUMS`. It is
  built with another name and renamed at the end. 14 days are kept; those that carry a label are not
  deleted on their own. They go to a folder of the machine (`deploy/server/backups`) so that copying them
  elsewhere is copying a folder.
- **A backup that fails does not remain as good.** Any step that fails stops the backup,
  deletes the half-done folder and ends with an error. Each backup runs in its own process and
  never inside an `if` of the shell, because there `set -e` stops stopping (see "Review").
- **The day's backup does not depend on an exact minute.** It is done on the first look from
  `BACKUP_TIME` onwards: if the machine or the service were stopped at that time, on
  coming back. The day is noted only when it goes well; if it fails, it is retried every ten minutes.
- **The master key does not go in the backup.** Neither does `.env`. The backup is not encrypted and brings
  the whole database (emails, password hashes, sessions): the backups folder and each
  backup remain with permission only for whoever administers the machine (700 and 600).
- **Updating stops the app.** `./install.sh` on an existing installation (running or
  stopped) stops the app and the scheduler, backs up with the label `antes-de-actualizar` and
  only then builds, migrates and starts. If that backup fails, it does not update. No
  old instance writes into an already migrated database (ADR 0005).
- **`/api/health`** (it was in F0's table of routes without a task): database, key check
  (ADR 0019) and date of the last successful heartbeat. It answers 503 if the database does not respond or the key does not
  open what is saved. It is public: it does not say version, names or quantities. The image's
  health check uses it.
- **Cleanup of temporary files on disk.** A write cut off by a crash left its temporary file
  in `.tmp` (noted by the review of task 12). The disk store adds `prune(antes)`,
  optional in the contract, and the hourly cleanup deletes those more than a day old.

## Proposals that were not asked for

Default values taken while building, for the team to decide: two instances by default; Caddy
with discovery by name; `X-Real-IP`; the 404 to `/api/internal/*` from outside; calling every
20 seconds; backup at 03:00 UTC with 14 days; backups in a folder of the machine and not in
the file store; stopping the app on updating; `/api/health` with those fields and its 503; the
cleanup of temporary files; esbuild as the build tool of `@mixto/db`.

From the review: doing the day's backup on coming back if it could not be done at its time, and retrying every
ten minutes if it fails; permissions only for whoever administers on the backups; rejecting on
installing an address with a port and the other badly set values; that the scheduler not follow
redirects.

## Review

The review (2026-11-18) found that a backup whose database copy failed was left
published as good, with an empty database and fingerprints that matched, and that the update went
ahead believing it had something to go back to. The cause: the backup ran inside an `if`, and there the
shell stops stopping at a command that fails even if `set -e` is on. Rule that remains for
every script of `deploy/`: what has to stop on a failure is not called from an `if`,
an `||` or an `&&`; it is run directly or in a separate process.

## How it is tested

- `deploy/scheduler.test.mjs` (runs in "Tests" and in "Agnosticism rule"): configuration,
  call with the secret, failures, that it does not follow redirects, that it does not accumulate listeners and that it never
  writes the secret.
- `deploy/backup.test.mjs` (runs in the same two jobs): it really runs `backup.sh` with
  `pg_dump`, `psql` and the clock swapped for test ones. A complete backup with its
  fingerprints and permissions; one that fails is not published; the daily one comes out once a day even if no
  look falls on the exact minute, does not come out before the time and is retried if it fails; old
  dailies are deleted and not those that carry a label. Also the syntax of the three scripts.
- `apps/web/src/deploy-config.test.ts`: the variables the compose gives the app pass the
  configuration's validation, and name only variables the app knows.
- Tests of the temporary cleanup and of `/api/health` against real Postgres.
- Manual walk noted in the F0 log: one-command installation on a machine with
  Docker and nothing of Mixto Lab, HTTPS, two instances, one heartbeat run per minute with
  calls to both at once, backup at the scheduled time and update with its backup.
