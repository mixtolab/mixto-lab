# 0132. Portability is measured by combination of mode and cache adapter

Date: 2026-11-24. Status: in main, not reviewed. F1 task 21 (N2), second part: the measurement at closing. It
does not touch sensitive paths. It follows [ADR 0124](0124-how-each-phase-1-criterion-is-measured.md).

## What was decided

1. **`apps/web/e2e/env.ts` reads `FLOWS_CACHE_DRIVER`** (`memory`, `postgres` or `redis`; Postgres if it is not
   set) and `FLOWS_REDIS_URL`. It is what ADR 0124 left pending for when another change came in.
2. **A value that is not an adapter is rejected**, like Redis without an address: falling back to Postgres would
   give a green that says nothing about the asked combination.
3. **`memory` does not exist in serverless** (the configuration rejects it: each function would have its own
   memory). There the serverless installation stays on Postgres. The "serverless × memory" cell is noted "not
   valid", not "green".
4. **With Redis, each installation uses its own numbered database** of `FLOWS_REDIS_URL` (1 for the first, 2 for
   the second...). The installations run at once; that way they do not share keys or delete each other. Database
   11 is used by `arranque-redis.spec.ts` and is not trampled.
5. **What reaches the app is tested** by `scripts/e2e-by-combination.test.mjs` (mode × adapter, the Redis
   database of each installation, the rejections), not only the script's plan.

## What is assumed, and what happens if it fails

- **That the tests' Redis can be used with numbered databases.** If the server had fewer than 9 databases, Redis
  rejects the selection and the app does not start: the walk goes red, not a false green. No data is lost or
  corrupted: they are test cache keys.
- **That the run with `memory` counts only the server cell.** The serverless installations run all the same, with
  Postgres. The measurement document says it.

## For the tasks that follow

- A new installation in `env.ts` uses `cacheEnvironment(which)`: it does not write `CACHE_DRIVER` by hand. Its
  Redis database comes out of its port (port − 3100 + 1); if the port goes out of the range of the server's
  databases, it has to be reviewed.
- A new cache adapter is added to `CACHE_DRIVERS` (`env.ts`) and to `DRIVERS`
  (`scripts/e2e-by-combination.mjs`), with its cell in the internal log.
