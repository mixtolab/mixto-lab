# 0017. Deployment in serverless mode

Date: 2026-11-17. Status: accepted. Task 15 of F0.

## Decision

- **The same code, other variables.** `RUN_MODE=serverless` with `CACHE_DRIVER=postgres` and
  `FILES_DRIVER=s3`; the configuration already rejects memory and disk in that mode (ADR 0003). The
  platform builds the standard Next.js app; there is no image or file of a
  platform of its own in the product. The guide (`docs/deployment/serverless.md`) says what the platform has to
  offer, without naming it; the examples with a name go in `deploy/examples/` when
  one is chosen.
- **Postgres behind a connection intermediary in transaction mode**, with a low
  `DATABASE_POOL_MAX` (2 in the example). The app uses nothing that depends on the connection
  between transactions: the locks it uses are transaction ones (first startup) or row ones
  (tasks). Migrating does need a direct connection, because its lock is a session one: migration happens
  before publishing, from the publication process. (It changed with
  [ADR 0054](0054-migrations-take-turns.md): the migrations' turn is already a
  transaction one; the direct connection is still needed so that the database notices if the process
  that migrates died.)
- **External scheduler**: anyone that calls every minute `POST /api/internal/tick` with
  `Authorization: Bearer <TICK_SECRET>`. The platform's works or `deploy/scheduler.mjs`
  (`--once` for a cron).
- **The task call waits for them to finish.** In serverless what runs after
  answering is cut, so it is not answered before. If the platform cuts the function before the
  cap of a task, the run remains open and the next call closes it as failed on
  passing its cap plus one minute (ADR 0012). The platform is asked for at least 60 seconds per
  call; the heartbeat takes less than a second.
- **Backup**: that of the managed Postgres and the versioning of the S3 storage; for one's
  own, the same `pg_dump` as server mode from any machine.

## Proposals that were not asked for

The minimum 60 seconds per call, `DATABASE_POOL_MAX=2` in the example and leaving the backups
of serverless mode to the managed service.

## How it is tested

- `apps/web/src/deploy-config.test.ts`: the example variables of serverless mode pass the
  configuration's validation, and with disk or in-memory cache it does not start.
- Walk noted in the F0 log: the built app, with `RUN_MODE=serverless`, Postgres
  behind an intermediary in transaction mode and files in a test S3 service,
  attended by a new process on each call that is shut down afterwards; the external scheduler
  calls every 20 seconds and the heartbeat leaves one run per minute.
- The test on a real platform is left for when the team chooses where and gives access (F0 tab
  of the plan, "What it needs from the team").
