# Remember that an optional service did not answer, so that only one wait is paid

Date: 2026-12-31

**What happened.** With Redis stopped or silent, every cached query waited 3 to 20 seconds before
running without cache, and the hourly cleanup never pruned the run history.

**Cause.** Each operation had its deadline, but nothing kept what the last one had learned, so a
request paid one deadline after another. The cleanup called the cache before the work that did not
need it.

**Since then.** The Redis adapter remembers it for a few seconds, and the cleanup does the work of the
database first. When a deadline is added to something the app can do without, count how many times
one request can pay it.

**Guarded by.** `packages/platform/src/cache/redis-down.test.ts` and
`packages/platform/src/jobs/housekeeping-cache-down.test.ts`, that fail with the old code.
