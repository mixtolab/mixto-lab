# 0097. The cache in Redis

Phase and task: F1

Date: 2026-11-22. Status: accepted, reviewed (boundary F1-3). Task 29 of F1 (level N3). No route of
`docs/templates/sensitive-routes.txt` changes. They touch files other tasks share: `pnpm-lock.yaml` (the
Redis client, authorized by the task), `.github/workflows/ci.yml` (the Redis service) and
`deploy/server/compose.yaml`. No migration. Anything marked as a proposal was not requested.

## What the task required

`CACHE_DRIVER=redis` was declared but disabled (ADR 0012): the configuration rejected it with "redis is
not available in this version". Task 29 writes the adapter, which meets the same contract as the
Postgres one and passes the same conformance suite **without changing any of its tests**, with the owned
claim of ADR 0075 and with deadlines on every operation (ADR 0083 and 0088).

## Decision

### 1. The client: `ioredis` 6.0.0

MIT license (the list of ADR 0049), exact version, published on 31-Jul-2026 (more than three months),
six small dependencies (`debug`, `denque`, `redis-errors`, `cluster-key-slot`, `@ioredis/commands`,
`standard-as-callback`) and **no install scripts** (only `prepublishOnly`). `pnpm check:supply` and
`pnpm check:agnostic` stay green with it. It was chosen because it offers what ADR 0083 requires of the
client, as options:

| ADR 0083 and 0088 require                         | `ioredis` option                                                                              |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Connecting with a deadline                        | `connectTimeout`                                                                              |
| A deadline per command                            | `commandTimeout`                                                                              |
| Releasing the connection of what does not respond | `socketTimeout`: with no data in that time while a command is waiting, it destroys the socket |
| Signs of life                                     | `keepAlive`                                                                                   |
| Nothing pending is applied afterwards             | `enableOfflineQueue: false` and `autoResendUnfulfilledCommands: false`                        |
| Lua scripts that reload themselves                | `defineCommand` (uses `EVALSHA` and, if Redis forgot it, `EVAL`)                              |

The maintained alternative, `redis` (node-redis), cancels a command with an abort signal; it was not
tested thoroughly, and closing an unresponsive connection would have to be written separately. No other
external dependency is added. `apps/web` adds `ioredis` as a development dependency only for the startup
walkthrough (`e2e/arranque-redis.spec.ts`), which inspects the test server's connections.

### 2. Each operation is a Lua script, with Redis's clock

`packages/platform/src/cache/redis.ts`. What ADR 0075 requires of an adapter:

- **Atomic.** Checking owner and expiry and then writing or deleting is a single script, which Redis
  runs without interruption. Nothing reads and then writes from the client. `setIfAbsent` is not a bare
  `SET NX PX` (see 3), but equivalent: a script that does not write if the key is live. It uses a single
  key per script (so it is valid on a cluster), although the task assumes a single server (see "What it
  assumes").
- **The clock is Redis's** (`TIME`, inside the script itself). Two instances with different clocks see
  an entry expire at the same instant. A test checks this by moving the process clock forward a year and
  back two: nothing valid changes.
- **Expired counts as absent**, renewal **does not change the value** and counts from now, the owner is
  compared by its JSON text (a saved number belongs to nobody) and validation is `set`'s: the same
  `assert*` functions of `types.ts` the other two adapters use.
- **No deadline:** a claim without `ttlMs` does not expire; renewing it gives it a deadline and
  releasing it deletes it (the case the suite has had since another change).

### 3. How entries expire in the suite (option (a) of ADR 0075)

The suite moves time with `clock.advance` in all its expiry cases, including the exact-boundary ones (an
instant before, whoever renews wins; at the instant, whoever claims wins). Redis has no clock the test
can move. Of the three options ADR 0075 left, "Changes from another change":

- **(a) Storing the expiry next to the value and comparing it in the script against a "now" that the
  script receives or, if empty, reads from `TIME`.** This is the one taken. It is the same idea as the
  Postgres adapter's own clock (`now`, without which it uses database time), and it is the only one that
  leaves the suite **untouched** with the boundary still checkable.
- (b) An `advance` function in the suite that actually waits: it would require years of waiting (some
  cases jump ten years) and would change the suite.
- (c) A separate suite for adapters where the service owns expiry, with real deadlines and without the
  boundary: tests would have to be changed or duplicated, and the exact boundary, which matters most for
  a claim, would go unchecked.

Storage: one hash per key, with the value (`v`, its JSON text) and the expiry (`e`, in milliseconds
since 1970, absent if it does not expire). The key also gets `PEXPIREAT` at that same instant, so Redis
deletes expired entries itself and they do not pile up. **Production and tests run the same script**:
only the source of "now" differs (`TIME` or the test's clock). With Redis's clock, the stored expiry and
the key's TTL coincide; with a test clock (starting in 2030), the key never actually expires and the
script decides. Two caveats:

- **A custom clock is for tests only and must be ahead of the real one**: otherwise Redis would delete
  the key as soon as it was written (`PEXPIREAT` in the past). `redis.ts` says so.
- Numbers the script passes to Redis are formatted with `%.0f`: Lua's default format would use exponent
  notation (`1.7e+12`), which Redis rejects.

**`prune()`**: Redis already deletes by itself what expires, so in production there is almost nothing to
clean. It walks the cache's keys with `SCAN` (never `KEYS`), in batches of 500 and with the prefix
escaped (`* ? [ ] \` count as text), and deletes whatever has expired but is still there, which happens
with a custom clock. It costs one pass over the Redis database per call (cleanup is hourly).

**The key prefix** is `mixto:cache:` (`REDIS_CACHE_KEY_PREFIX`), a code value that the tests replace
with their own in each case: they never empty the database (that already happened with the S3 bucket,
and the local control and other threads use the same Redis).

### 4. Deadlines (ADR 0083 and 0088): in configuration, none hard-coded

| Deadline      | Variable (seconds)              | Default | What happens on expiry                                                                                                                                     |
| ------------- | ------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connecting    | `REDIS_CONNECT_TIMEOUT_SECONDS` | 10      | How long an operation waits for the connection to be ready; `connectTimeout` cuts the connection attempt itself. It fails with `storage_operation_timeout` |
| Each command  | `REDIS_COMMAND_TIMEOUT_SECONDS` | 3       | The command fails with `storage_operation_timeout` and, with no data in that time, **the socket is destroyed** and the client reconnects by itself         |
| Signs of life | `REDIS_KEEPALIVE_SECONDS`       | 30      | The system declares a silently dropped connection dead; operations on it fail and it is reopened                                                           |

Integers from 1 to 600, 600 and 7200 are validated. The per-command one (3 s, proposed value) is shorter
than the result cache's deadline (`operationMs`, 5 s by default; ADR 0083): the client's fires first and
is the one that releases what the operation holds; the result cache's is the safety net behind it.
Raising it above that deadline would make the safety net fire first, without releasing the connection
until the client's expires.

What the adapter configures and the tests check (with a TCP intermediary, `testing/tcp-proxy.ts`):

- **`commandTimeout` alone is not enough.** In `ioredis` it only rejects the promise: the connection
  stays occupied, with the command in its queue. It is the same mistake as `pg`'s `query_timeout` in
  ADR 0088. So it is paired with `socketTimeout` (same deadline): a socket that receives no data while a
  command is waiting is destroyed. It does not kill idle connections: it only runs while a command is
  pending.
- **No offline queue and no resending on reconnect.** By default, `ioredis` keeps commands it could not
  send and resends them on reconnecting, including those already reported failed on deadline: a "failed"
  `SET NX` could be applied later, leaving a half-made claim. With `enableOfflineQueue: false` and
  `autoResendUnfulfilledCommands: false` none of that happens. Callers arriving while the connection is
  down wait, together, for it to be ready (up to the connect deadline) and fail visibly if it does not
  get there.
- **It reconnects on its own**, with a backoff growing from 50 ms in 50 ms steps up to a quarter of the
  connect deadline: an operation waiting for the connection sees several attempts, and a Redis that
  comes back is noticed quickly. No 5 s client backoff can exceed the connect deadline.
- No `CLIENT SETINFO` or readiness check (`INFO`) on connecting: fewer commands that could go
  unanswered.
- **The errors**: `AppError` `internal` with reason `storage_operation_timeout` (with `limitMs`) or
  `cache_unavailable`. They do not echo the address: it is parsed with `readRedisUrl` and passed to the
  client in parts; neither server nor password appears in a message or in the details.

### 5. Configuration and startup

`packages/core/src/config.ts`: `CACHE_DRIVER=redis` requires `REDIS_URL` and starts, in server mode and
in serverless mode (`RUN_MODE=serverless`; only `memory` is unusable there). Without `REDIS_URL`, or
with a malformed one, it does not start and names the variable. The address format is parsed in a single
place (`packages/core/src/redis-url.ts`, `readRedisUrl`) used by both the configuration and the adapter,
so whatever the configuration accepts, the adapter can open: `redis://` or `rediss://`, optional user
and key (the key is written encoded if it contains `@`, `/` or `:`), port 1 to 65535, database `/N`,
without parameters or fragment. **The message does not echo what was written**, and a test checks this
with made-up passwords in the configuration, app startup and the adapter. The password lives only in
`REDIS_URL`, and the log already hides `redis://` and `rediss://` addresses (`log.test.ts`).

Building the cache **does not connect**: the first operation opens the connection (`lazyConnect`).
Importing the module, `pnpm build` and startup open no socket, and an absent Redis does not prevent
startup: operations fail visibly until it is back. `createCacheFromConfig` returns the adapter as is; it
is **not** wrapped in `createDeadlineCache` (ADR 0083).

### 6. The installation

- `docs/installation.md` (section 2, [Caching in Redis](../installation.md#caching-in-redis-optional))
  and `docs/deployment/server.md` explain how to use it, which Redis (a single instance, tested with 7),
  why with a password (connectors reach internal networks by default) and what happens if it does not
  respond. `docs/deployment/serverless.md` and `deploy/serverless/serverless.env.example` mention it.
- `deploy/server/compose.yaml`: an **optional** `redis` service (`profiles: ["redis"]`, enabled with
  `COMPOSE_PROFILES=redis` in `.env`), with a pinned image (`redis:7.4.12-alpine`), no ports exposed,
  which **does not start without `REDIS_PASSWORD`**, persists nothing to disk and has a memory cap
  (`REDIS_MAXMEMORY`, 256 MB) with least-recently-used eviction. Nothing depends on it: with
  `CACHE_DRIVER=postgres` (the default) compose behaves as usual. The app receives `CACHE_DRIVER`,
  `REDIS_URL` and the three deadlines from `.env`, and `deploy-config.test.ts` checks that every
  `REDIS_*` variable of the configuration reaches the `app` service (the class of serious failure the
  review found with the `DATABASE_*` ones).

### 7. A missing generation never takes a previously used value (fix in `query-cache.ts`)

The invalidation generations (`qepoch/<espacio>/…`, ADR 0041) live in the cache, not in the database.
Until now a missing one was read as `"0"`, the same value under which results from before the first
invalidation were saved. In Postgres a generation only goes missing if it expires or someone deletes it;
**in Redis the cache itself can evict it under memory pressure, whatever policy the installation uses**,
and then invalidated results got their key back and were served. That breaks "correct cache" (an F1
criterion), not merely costs an extra query.

The cause is that "missing" meant an already used value. It is not fixed with a Redis memory policy (the
compose file is not what every client installs): the cause is removed. `readEpochs`
(`apps/web/src/server/query-cache.ts`), the only one that reads them, **creates a new random generation
when one is missing**, with `setIfAbsent`: if two instances do so at once, one wins and both use it.
Whatever was saved under any previous generation no longer matches any key and expires on its own.
Losing a generation costs the same as an invalidation: recomputing. It works the same with all three
adapters (memory, Postgres and Redis), because it only uses the contract (`get` and `setIfAbsent`);
there is no Redis code there.

- A created generation lives the `QUERY_CACHE_MAX_AGE_HOURS` maximum (8760 h) plus one hour, longer than
  any result; nothing depends on that: if it expired earlier, the next read creates another.
- If after three attempts none is agreed (another instance creates it and it is lost, every time), or
  what is stored is not a string, `readEpochs` fails with `cache_epoch_unreadable` and the query
  proceeds **without cache**, as with any other cache failure. Never a fixed value.
- It changes what is stored: after upgrading, the first read of each scope creates its generation (one
  extra write, once), and results saved with `"0"` are left without a key: they are recomputed once,
  never served. No migration or document conversion (the cache can be emptied without losing data, ADR
  0075).
- It does not touch `query-run*.ts` (sensitive route) or `result-cache.ts`: `readEpochs` keeps its
  signature and is the one `query-run-cache.ts` already called.
- Tests (`query-cache.test.ts`): with Postgres and with Redis, saving a result, invalidating, deleting
  the generations (like an eviction) and asking again does not return the old result, and two instances
  agree on the new one; it fails with the previous code (`Expected: "source", Received: "cache"`).
  Besides: the first read creates random values (memory and Postgres), a loss yields never-used values,
  24 concurrent reads from two instances agree on one, and without agreement it fails visibly.

## What it assumes, and what happens if it fails

- **A single Redis server** (not Redis Cluster), version 7 (the tested one; earlier ones were not
  tested: reading `TIME` in a script that then writes requires effects replication). On a cluster the
  scripts would still be valid (one key per script), but `prune()` would only cover one node. Nothing
  serious: whatever is left expires on its own.
- **What is lost is only cache.** If Redis restarts without persistence or evicts keys under memory
  pressure, what is lost is saved results (recomputed), claims (two instances may compute the same thing
  at once, which ADR 0041 already accepted: "one query extra, never someone else's result") and
  invalidation generations: a missing one is created new (point 7), so losing it costs the same as an
  invalidation and never delivers what was invalidated. The first version of this ADR got this wrong: it
  assumed the generations lived in the database.
- **One Redis database per installation.** The key prefix is fixed (`mixto:cache:`). The cache's keys
  (`qres/`, `qflight/`, `qepoch/<espacio>/…`) carry `uuidv7` identifiers, so two unrelated installations
  sharing a Redis do not collide. A **copy restored from another installation's backup** (a test one
  made from the production backup) has the same identifiers: if both point to the same Redis and
  database, they share saved results, invalidation generations and claims, and one can serve what the
  other computed. It is assumed that each installation has its own Redis or Redis database (`/<número>`
  in `REDIS_URL`); `docs/installation.md` says so. Nothing in the code checks it, and if it fails no
  stored data is lost or corrupted: only the cache serves something foreign until it expires or is
  invalidated. A configurable prefix would solve it without switching database (see below).
- **Bytes already sent to an unresponsive Redis may be executed when it wakes** (the response was lost,
  not the command). No client can prevent this. For a claim, it means a claim that nobody is computing,
  owned by its owner (who can still renew or release it) and that expires on its deadline. Never lost or
  changed data. A test demonstrates it with an intermediary that passes the command through and holds
  back the response.
- **The per-command deadline assumes a healthy operation takes less than it.** If it takes longer, it
  fails visibly and the connection is closed and reopened. A very large value over a slow network calls
  for raising `REDIS_COMMAND_TIMEOUT_SECONDS`.
- **Redis's clock is the primary's.** A failover to a primary with a different clock shifts expiry by
  the difference: at most one claim or entry more or less.

## Tests

- `packages/platform/src/cache/redis.test.ts` (49 cases with Redis): the **whole conformance suite**
  against Redis, without changing any of its tests (with two instances, `sibling`); Redis's clock (the
  stored expiry lies between two reads of the server's `TIME`, the key's TTL, and moving the process
  clock forward a year or back two changes nothing); Redis deletes expired entries on its own;
  twenty-five rounds of ten clients racing on one claim (only one wins, only its owner renews and
  releases); the scripts are reloaded after `SCRIPT FLUSH`; the cleanup with a prefix with pattern signs
  and in batches (1300 entries); the cache built from the configuration in server mode and serverless
  mode; and, with a TCP intermediary, "a Redis that does not respond": it fails on its deadline and
  closes its connection, what was not answered is not applied later, a claim whose response was lost
  stays set and belongs to its owner, a server that accepts but never answers, a Redis that goes down
  and comes back, and many concurrent operations with the connection down (without piling up listeners).
- `packages/platform/src/result-cache/result-cache-redis.test.ts`: "a renewal that never responds" with
  the result cache over a stalled Redis: the result cache's deadline is set to one minute, so only the
  client's can cut the renewal and release its connection; the computing request returns its result and
  leaves the claim free.
- `packages/core`: the configuration (`config.test.ts`, `redis-url.test.ts`): it starts with Redis,
  requires the address, validates it without echoing it and validates the three deadlines.
- `apps/web`: `instrumentation-node.test.ts` (startup in server and serverless mode, and rejection of a
  bad address without echoing the password), `deploy-config.test.ts` (the compose and the serverless
  example) and `e2e/arranque-redis.spec.ts` (the real `standalone` output, in both modes: it serves, a
  task call uses the cache and leaves a connection in Redis; with a bad address it does not start and
  does not echo the password).
- Without `TEST_REDIS_URL`, tests that need Redis are skipped, like the S3 ones without `TEST_S3_*`,
  unless the run requires Redis (`MIXTO_TEST_REQUIRE_SERVICES=redis`): then they fail, saying what is
  missing ([ADR 0107](0107-real-service-suites-are-not-skipped-silently.md)). CI starts a Redis
  alongside Postgres (jobs `test` and `flows`) and requires it. `turbo.json` passes `TEST_REDIS_URL`
  through to the tests: without that, turbo stripped it and every Redis suite was skipped, CI included.
- **Without the deadline, they go red.** Removed one at a time (without committing that): without
  `commandTimeout` or `socketTimeout`, the four "does not respond" tests and the result-cache one never
  return and fail on the test's own deadline; with only `commandTimeout` (no `socketTimeout`), those
  that check the connection closed fail; with the default queue and resending, the one checking that
  held-back commands are not applied later fails.

## For the tasks that follow

- Anyone who stores data in the cache and reads its absence as a value ("there is no generation, so it
  is 0") has to allow for the cache losing keys without warning (Redis evicts them): absence must never
  equal an already used value. Create a new one, as `readEpochs` does (point 7).
- **Another change** (the cache's direct path dates at the start) touches `result-cache.ts`. This ADR
  did not touch that file: nothing here requires it.
- Anyone who stores something in the cache under a new key validates it with the `assert*` functions of
  `types.ts`: the Redis adapter does so like the other two.
- Request code that reads the cache keeps using `createDeadlineCache` (ADR 0083). With Redis there are
  two deadlines: the client's (releases the connection) and the wrapper's (stops waiting).
- Another adapter that leaves expiry to the service should follow the same approach: expiry stored next
  to the value, a "now" the script receives or reads from the service, and the suite untouched.
- If `prune()` ever becomes a burden (a great many keys), switch to an index of keys by expiry (`ZSET`)
  without touching the contract; it is not needed today.
- A configurable key prefix (`REDIS_KEY_PREFIX`), which would allow a restored copy or a Redis shared
  with other applications without switching database, remains open (proposal): today the prefix is the
  one in the code.
