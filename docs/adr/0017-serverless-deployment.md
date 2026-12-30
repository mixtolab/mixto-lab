# 0017. Deployment in serverless mode

Phase and task: F0 · 15

Date: 2026-11-17. Status: accepted. Task 15 of F0.

## Decision

- **The same code, different variables.** `RUN_MODE=serverless` with `CACHE_DRIVER=postgres` and
  `FILES_DRIVER=s3`; the configuration already rejects memory and disk in that mode (ADR 0003). The
  platform builds the standard Next.js app; the product has no image or file specific to any platform.
  The guide (`docs/deployment/serverless.md`) says what the platform has to offer, without naming one;
  examples with a name go in `deploy/examples/` once one is chosen.
- **Postgres behind a connection intermediary in transaction mode**, with a low `DATABASE_POOL_MAX` (2
  in the example). The app uses nothing that depends on keeping the same connection between
  transactions: the locks it uses are transaction locks (first startup) or row locks (tasks). Migrating
  does need a direct connection, because its lock is a session lock: migration happens before
  publishing, from the publishing process. (This changed with [ADR 0054](0054-migrations-take-turns.md):
  the migrations' turn is now a transaction lock; the direct connection is still needed so that the
  database notices if the migrating process dies.)
- **External scheduler**: anything that calls `POST /api/internal/tick` every minute with
  `Authorization: Bearer <TICK_SECRET>`. The platform's own works, as does `deploy/scheduler.mjs`
  (`--once` for a cron).
- **The task call waits for the tasks to finish.** In serverless mode, whatever runs after the response
  is cut off, so it does not respond before then. If the platform cuts the function off before a task's
  cap, the run stays open and the next call closes it as failed once it passes its cap plus one minute
  (ADR 0012). The platform must allow at least 60 seconds per call; the heartbeat takes less than a
  second.
- **Backup**: the managed Postgres backups and the versioning of the S3 storage; to make your own, the
  same `pg_dump` as server mode, from any machine.

## Proposals that were not asked for

The minimum of 60 seconds per call, `DATABASE_POOL_MAX=2` in the example and leaving serverless backups
to the managed service.

## How it is tested

- `apps/web/src/deploy-config.test.ts`: the example variables for serverless mode pass the configuration
  validation, and with a disk or in-memory cache it does not start.
- A walkthrough recorded in the F0 log: the built app with `RUN_MODE=serverless`, Postgres behind an
  intermediary in transaction mode and files in a test S3 service, served by a new process for each call
  that is shut down afterwards; the external scheduler calls every 20 seconds and the heartbeat leaves
  one run per minute.
- Testing on a real platform is left for when the team chooses one and gives access (F0 tab of the plan,
  "What it needs from the team").
