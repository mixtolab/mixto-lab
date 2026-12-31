# 0132. Portability is measured by combination of mode and cache adapter

Phase and task: F1

Date: 2026-11-24. Status: in main, not reviewed. F1 task 21 (N2), part two: measurement at close. It
touches no sensitive paths. It follows [ADR 0124](0124-how-each-phase-1-criterion-is-measured.md).

## What was decided

1. **`apps/web/e2e/env.ts` reads `FLOWS_CACHE_DRIVER`** (`memory`, `postgres` or `redis`; Postgres if
   unset) and `FLOWS_REDIS_URL`. ADR 0124 left this pending until another change landed.
2. **Non-adapter values are rejected**, as is Redis without an address: falling back to Postgres would
   give a green saying nothing about the requested combination.
3. **`memory` does not exist in serverless** (the configuration rejects it: each function would have its
   own memory). There the serverless installation stays on Postgres. The "serverless × memory" cell is
   marked "not valid", not "green".
4. **With Redis, each installation uses its own numbered database** in `FLOWS_REDIS_URL` (1 for the
   first, 2 for the second...). Installations run concurrently, so they neither share keys nor delete
   each other's. Database 11 is used by `arranque-redis.spec.ts` and is left alone.
5. **What reaches the app is tested** by `scripts/e2e-by-combination.test.mjs` (mode × adapter, each
   installation's Redis database, rejections), not just the script's plan.

## What is assumed, and what happens if it fails

- **That the test Redis supports numbered databases.** With fewer than 9 databases, Redis rejects the
  selection and the app does not start: the walkthrough goes red, not a false green. Nothing is lost or
  corrupted: just test cache keys.
- **That the `memory` run counts only for the server cell.** Serverless installations still run, with
  Postgres. The measurement document says so.

## For the tasks that follow

- A new installation in `env.ts` uses `cacheEnvironment(which)`, never hand-writing `CACHE_DRIVER`. Its
  Redis database derives from its port (port − 3100 + 1); a port beyond the server's database range
  needs review.
- Add a new cache adapter to `CACHE_DRIVERS` (`env.ts`) and `DRIVERS`
  (`scripts/e2e-by-combination.mjs`), with its cell in the internal log.
