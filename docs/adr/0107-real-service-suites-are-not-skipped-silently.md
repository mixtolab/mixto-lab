# 0107. Real-service suites are not skipped silently

Phase and task: F1

Date: 2026-11-22. Status: accepted, reviewed (boundary F1-3). It came out of task 29 (Redis, other
pending, ADR 0097) and applies to every suite that needs a real service. A new decision, not requested
by the plan; what is marked as a proposal was not asked for.

## What was happening

The Redis suites run against a real Redis (`TEST_REDIS_URL`) and are skipped without the variable, so
that everything can run on a machine without Docker. The local control and CI exported the variable, but
**turbo filtered it out**: `turbo.json` only lets through `TEST_DATABASE_URL`, `TEST_S3_*` and
`MIXTO_TEST_*` (`passThroughEnv`). Result, measured: with turbo `redis.test.ts (3 tests | 1 skipped)`
and `result-cache-redis.test.ts (1 test | 1 skipped)`; without turbo, 49 and 1. The control run came out
green with 4611 tests while the cache was tested against no Redis at all, and the same would have
happened on GitHub. A silent skip in CI is a suite that stopped testing with nobody noticing. Nothing
prevented it: Postgres fails loudly if `TEST_DATABASE_URL` is missing, but S3 and Redis are skipped. The
only `MIXTO_TEST_*` variables were connection-gate knobs.

## Decision

1. **`turbo.json` passes `TEST_REDIS_URL` through**, like the S3 ones. (Like the others, it is not part
   of turbo's hash: a cached turbo run can return a result produced without Redis. The local control and
   CI run without cache.)

   **Note of 26-Nov-2026:** the `test` task no longer uses turbo's cache, so a result produced without
   the service is not replayed ([ADR 0165](0165-tests-run-without-the-turbo-cache.md)).
2. **`MIXTO_TEST_REQUIRE_SERVICES`** (proposal): a comma-separated list of services (`redis`, `s3`) that
   the run **requires**. If a listed service is missing one of its variables, its suite fails and says
   which; if it is not listed, it is skipped as usual. Valid names are a closed list
   (`KNOWN_TEST_SERVICES`): a nonexistent name (`rdis`) is an error, not a service nobody requires. A
   blank variable counts as missing. It passes through turbo under `MIXTO_TEST_*`.
3. **One rule, two tools.** The rule (`checkService`: `ready`, `fail` or `skip`) is in
   `packages/platform/src/testing/services-env.ts`, which imports neither vitest nor Playwright
   (`@mixto/platform/testing/services`). For vitest, `serviceSuite(servicio, variables, título, cuerpo)`
   (`testing/services.ts`) registers the body, or a failing test, or the skipped suite. The Playwright
   walkthroughs use `checkService` and register their own failing test (`e2e/arranque-redis.spec.ts`).
4. **Applied to Redis** (`redis.test.ts`, `result-cache-redis.test.ts`, the Redis variant of
   `query-cache.test.ts` and the `arranque-redis` walkthrough). **S3 is left ready** (`files.test.ts`,
   the S3 part of `result-cache.test.ts` and the walkthroughs with `FLOWS_S3`); it was not touched here
   because another task is working on those files; it goes in a separate issue.
5. **`ci.yml`** sets `MIXTO_TEST_REQUIRE_SERVICES: redis` in the `test` and `flows` jobs, next to their
   Redis service. Only `redis` for now.
6. **The local control** has to export the following so that all the Redis suites run (the walkthrough
   too): `TEST_REDIS_URL` (without a password, `redis://localhost:6450` works; the tests use their own
   prefix, the walkthrough uses database 11 and runs `SCRIPT FLUSH`, so Redis needs at least 12
   databases (16 by default) and must not restrict `CLIENT LIST`, `KEYS` or `SCRIPT`) and
   `MIXTO_TEST_REQUIRE_SERVICES=redis`. For the walkthroughs also `FLOWS_ADMIN_DATABASE_URL`, as always;
   the Redis walkthrough's serverless mode also requires `TEST_S3_*` (it is skipped without them while
   S3 is not required).

## What it assumes, and what happens if it fails

- **That whoever lists a service has it running.** If not, the run fails visibly, never silently
  passing: that is the point. Anyone running locally without Docker does not set it and things are
  skipped as usual.
- **That the service name is spelled right**: the closed list checks it.
- A suite that does not use the helper can still be skipped silently. There is no way to force this from
  outside; the rule is that every real-service suite uses it (see below).

## Tests

`packages/platform/src/testing/services.test.ts`, **without depending on Docker**: parsing the list, the
invalid name, `ready`/`fail`/`skip`, and `serviceSuite` with a fake registrar that records what was
registered: with the variables it registers the suite; without them and not required, it skips it;
without them and required, it registers a test whose body throws saying which is missing. Also checked
by running the real suites: without the variable and not required they are skipped; without the variable
and required they fail with `The redis service is required … TEST_REDIS_URL is missing`; with Redis they
pass. Likewise the Playwright walkthrough (all three cases).

## For the tasks that follow

- **Every new suite that needs a real service** uses `serviceSuite` (vitest) or `checkService`
  (Playwright), and the service is added to `KNOWN_TEST_SERVICES`.
- **S3** (separate issue): apply the helper to `files.test.ts`, to the S3 part of
  `result-cache.test.ts` and to the walkthroughs with `FLOWS_S3`, and add `s3` to the list in `ci.yml`.
- Postgres already fails loudly without its variable; it does not need the list.
