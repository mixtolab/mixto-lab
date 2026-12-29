# 0107. The suites of a real service are not skipped silently

Date: 2026-11-22. Status: accepted, reviewed (boundary F1-3). It came out of task 29 (Redis, other pending, ADR 0097)
and holds for every suite that needs a real service. A new decision, not asked for by the plan;
what is marked as a proposal was not asked for.

## What was happening

The Redis suites run against a real Redis (`TEST_REDIS_URL`) and, without the variable, are
skipped so that everything can run on a machine without Docker. The local control and CI exported the
variable, but **turbo filtered it out**: `turbo.json` only lets through `TEST_DATABASE_URL`,
`TEST_S3_*` and `MIXTO_TEST_*` (`passThroughEnv`). Result, measured: with turbo
`redis.test.ts (3 tests | 1 skipped)` and `result-cache-redis.test.ts (1 test | 1 skipped)`; without
turbo, 49 and 1. The control came out green with 4611 tests and the cache not tested against any Redis,
and the same would have happened on GitHub. A silent skip in CI is a suite that stopped testing without
anyone seeing it. Today nothing prevented it: Postgres fails loudly if `TEST_DATABASE_URL` is missing, but
S3 and Redis are skipped. The `MIXTO_TEST_*` there were only knobs of the connection
gate.

## Decision

1. **`turbo.json` lets `TEST_REDIS_URL` through**, like the S3 ones. (Like the others, it does not go into
   turbo's hash: a run with turbo cache can return a result made without Redis. The
   local control and CI run without cache.)

   **Note of 26-Nov-2026:** the `test` task no longer uses turbo's cache, so a
   result made without the service is not repeated ([ADR 0165](0165-tests-run-without-the-turbo-cache.md)).
2. **`MIXTO_TEST_REQUIRE_SERVICES`** (proposal): a list of services, separated by commas
   (`redis`, `s3`), that the run **requires**. If a service is in the list and one of its
   variables is missing, its suite fails saying which is missing; if it is not in the list, it is skipped as always.
   The valid names are a closed list (`KNOWN_TEST_SERVICES`): a name that does not exist
   (`rdis`) is an error, not a service nobody requires. A blank variable counts as
   missing. It goes through turbo with `MIXTO_TEST_*`.
3. **One rule, two tools.** The rule (`checkService`: `ready`, `fail` or `skip`) is in
   `packages/platform/src/testing/services-env.ts`, which imports neither vitest nor Playwright
   (`@mixto/platform/testing/services`). For vitest, `serviceSuite(servicio, variables, título,
   cuerpo)` (`testing/services.ts`) registers the body, or a test that fails, or the
   skipped suite. The Playwright walks use `checkService` and register their own test that
   fails (`e2e/arranque-redis.spec.ts`).
4. **Applied to Redis** (`redis.test.ts`, `result-cache-redis.test.ts`, the Redis variant of
   `query-cache.test.ts` and the `arranque-redis` walk). **It is left ready for S3**
   (`files.test.ts`, the S3 part of `result-cache.test.ts` and the walks with `FLOWS_S3`), which
   was not touched here because another task is working on those files; it goes in a separate issue.
5. **`ci.yml`** sets `MIXTO_TEST_REQUIRE_SERVICES: redis` in the `test` and `flows` jobs, next to
   their Redis service. For now only `redis`.
6. **The local control** has to export, so that all the Redis ones run (also the
   walk): `TEST_REDIS_URL` (without a key, `redis://localhost:6450` works; the tests use a
   prefix of their own, the walk database 11 and does `SCRIPT FLUSH`, so Redis needs at
   least 12 databases, 16 from the factory, and cannot restrict `CLIENT LIST`, `KEYS` or `SCRIPT`) and
   `MIXTO_TEST_REQUIRE_SERVICES=redis`. For the walks also `FLOWS_ADMIN_DATABASE_URL`, as
   always; the serverless mode of the Redis walk also asks for `TEST_S3_*` (it is skipped without
   them while S3 is not required).

## What it assumes, and what happens if it fails

- **That whoever puts the variable in the list has their service up.** If not, the run fails
  visibly, it never passes silently: that is the point. Whoever runs locally without Docker does not set it and
  things are skipped as always.
- **That the service name is spelled right**: the closed list checks it.
- A suite that does not use the helper can still be skipped silently. There is no way to force it from
  outside; the rule is that every real service suite use it (see below).

## Tests

`packages/platform/src/testing/services.test.ts`, **without depending on Docker**: the reading of the
list, the invalid name, `ready`/`fail`/`skip`, and `serviceSuite` with a fake register that
notes what was registered: with the variables it registers the suite; without them and without requiring it, it skips it; without
them and requiring it, it registers a test whose body throws saying which is missing. Also checked by
running the real suites: without the variable and without requiring it they are skipped; without the variable and requiring it
they fail with `The redis service is required … TEST_REDIS_URL is missing`; with Redis they pass. The
Playwright walk, the same (the three cases).

## For the tasks that follow

- **Every new suite that needs a real service** uses `serviceSuite` (vitest) or `checkService`
  (Playwright), and the service is added to `KNOWN_TEST_SERVICES`.
- **S3** (separate issue): apply the helper to `files.test.ts`, to the S3 part of
  `result-cache.test.ts` and to the walks with `FLOWS_S3`, and add `s3` to the list in `ci.yml`.
- Postgres already fails loudly without its variable; it does not need the list.
