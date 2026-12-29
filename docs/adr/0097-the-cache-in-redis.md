# 0097. The cache in Redis

Date: 2026-11-22. Status: accepted, reviewed (boundary F1-3). Task 29 of F1 (level N3). No
route of `docs/templates/sensitive-routes.txt` changes. They touch files other tasks share:
`pnpm-lock.yaml` (the Redis client, authorized by the task), `.github/workflows/ci.yml` (the
Redis service) and `deploy/server/compose.yaml`. No migration. What is marked as a proposal was not
asked for.

## What the task asked

`CACHE_DRIVER=redis` was declared and switched off (ADR 0012): the configuration rejected it with "redis
is not available in this version". Task 29 writes the adapter, which meets the same contract
as the Postgres one and passes the same conformance suite **without changing any of its tests**, with
the owned claim of ADR 0075 and with deadlines on every operation (ADR 0083 and 0088).

## Decision

### 1. The client: `ioredis` 6.0.0

MIT license (the list of ADR 0049), exact version, published on 31-Jul-2026 (more than three months),
six small dependencies (`debug`, `denque`, `redis-errors`, `cluster-key-slot`,
`@ioredis/commands`, `standard-as-callback`) and **no install scripts** (only
`prepublishOnly`). `pnpm check:supply` and `pnpm check:agnostic` stay green with it. It was chosen
because it brings what ADR 0083 asks of the client, written as options:

| ADR 0083 and 0088 ask                             | `ioredis` option                                                                              |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Connecting with a deadline                        | `connectTimeout`                                                                              |
| A deadline per command                            | `commandTimeout`                                                                              |
| Releasing the connection of what does not respond | `socketTimeout`: with no data in that time while a command is waiting, it destroys the socket |
| Signs of life                                     | `keepAlive`                                                                                   |
| Nothing pending is applied afterwards             | `enableOfflineQueue: false` and `autoResendUnfulfilledCommands: false`                        |
| Lua scripts that reload themselves                | `defineCommand` (uses `EVALSHA` and, if Redis forgot it, `EVAL`)                              |

The maintained alternative, `redis` (node-redis), cuts a command with a cancellation signal; it was not
tested thoroughly, and closing the connection of what does not respond would have to be written separately. No other external dependency is added. `apps/web` adds `ioredis` as
a development dependency only for the startup walk (`e2e/arranque-redis.spec.ts`), which
looks at the connections of the test server.

### 2. Each operation is a Lua script, with Redis's clock

`packages/platform/src/cache/redis.ts`. What ADR 0075 requires of an adapter:

- **Atomic.** Comparing the owner, the validity and writing or deleting is a single script, which Redis runs
  without interruption. Nothing reads and then writes from the client. `setIfAbsent` is not a bare `SET NX PX`
  (see 3), but it is the same: a script that does not write if the key lives. It works on Redis with
  a single key per script (it is valid in a cluster), although the task assumes a single server
  (see "What it assumes").
- **The clock is Redis's** (`TIME`, inside the script itself). Two instances with different clocks
  see an entry expire at the same instant. A test checks it with this process's clock
  moved forward a year and back two: nothing of what is valid changes.
- **Expired counts as absent**, renewal **does not change the value** and counts from now, the
  owner is compared by its JSON text (a saved number belongs to nobody) and the validation is that of
  `set`: the same `assert*` of `types.ts` the other two adapters use do it.
- **No deadline:** a claim without `ttlMs` does not expire; renewing it gives it a deadline and releasing it deletes it
  (the case the suite already has since another change).

### 3. How entries expire in the suite (way out (a) of ADR 0075)

The suite moves time with `clock.advance` in all its expiry cases, also those of the
exact edge (an instant before, whoever renews wins; at the instant, whoever claims wins). Redis has no
clock the test can move. Of the three ways out ADR 0075 left, "Changes from another change":

- **(a) Saving the expiry next to the value and comparing it in the script, against a "now" the
  script receives or, if it comes empty, reads from `TIME`.** It is the one taken. It is the same idea as the
  Postgres adapter's own clock (`now`, without which it is the database's time), and it is the only one that
  leaves the suite **untouched** and with the edge checkable.
- (b) An `advance` function in the suite that really waits: it asks for years of waiting (there are cases that
  move forward ten years) and would change the suite.
- (c) A separate suite for adapters with the service's deadline, with real deadlines and without the edge:
  tests would have to be changed or duplicated, and the exact edge, which is what matters most in a claim,
  is left unchecked.

How it is stored: a hash per key, with the value (`v`, its JSON text) and the expiry (`e`, in
milliseconds since 1970, absent if it does not expire). Besides, the key carries `PEXPIREAT` at that same
instant, so that Redis deletes what expired by itself and it does not pile up. **Production and tests run the
same script**: only where "now" comes from changes (`TIME` or the test's clock). With Redis's
clock, the saved expiry and the key's deadline coincide; with a test clock (2030 from the
factory), the key never really expires and the script decides. Two cares:

- **A clock of one's own is only for tests and has to be ahead of the real one**: otherwise, Redis would delete
  the key on writing it (`PEXPIREAT` in the past). It is said in `redis.ts`.
- The numbers the script passes to Redis go out with `%.0f`: Lua's ordinary format puts them with
  an exponent (`1.7e+12`) and Redis would not accept them.

**`prune()`**: Redis already deletes by itself what expires, so in production there is almost nothing to clean.
It goes through the cache's keys with `SCAN` (never `KEYS`), in batches of 500 and with the prefix
escaped (`* ? [ ] \` count as text), and deletes what already expired and is still there, which is what happens
with a clock of one's own. It costs going through the Redis database once per call (cleanup is hourly).

**The key prefix** is `mixto:cache:` (`REDIS_CACHE_KEY_PREFIX`), a value of the code that
the tests change to one of their own in each case: they never empty the database (it already happened with the S3 bucket,
and the local control and other threads use the same Redis).

### 4. Deadlines (ADR 0083 and 0088): in the configuration, none written in the code

| Deadline      | Variable (seconds)              | Default | What happens on expiry                                                                                                                                  |
| ------------- | ------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connecting    | `REDIS_CONNECT_TIMEOUT_SECONDS` | 10      | How long an operation waits for the connection to be ready; the connection itself is cut by `connectTimeout`. It fails with `storage_operation_timeout` |
| Each command  | `REDIS_COMMAND_TIMEOUT_SECONDS` | 3       | The command fails with `storage_operation_timeout` and, with no data in that time, **the socket is destroyed** and the client reconnects by itself      |
| Signs of life | `REDIS_KEEPALIVE_SECONDS`       | 30      | The system gives up for dead a connection cut without warning; what runs through it fails and it is reopened                                            |

Integers from 1 to 600, 600 and 7200 are validated. That of each command (3 s, proposed value) is lower than the
deadline of the result cache (`operationMs`, 5 s by default; ADR 0083): the client's cuts
first and is the one that releases what the operation holds; the result cache's is the net
behind. Raising it above that deadline leaves the net behind cutting first, without releasing the
connection until the client's expires.

What the adapter fixes and the tests check (with a TCP intermediary, `testing/tcp-proxy.ts`):

- **`commandTimeout` alone is not enough.** In `ioredis` it only rejects the promise: the connection stays
  taken, with the command in its queue. It is the same mistake as the `query_timeout` of `pg` in ADR
  0088. That is why it goes with `socketTimeout` (same deadline): the socket that receives no data while a
  command is waiting is destroyed. It does not kill an idle connection: it only runs while there is a
  pending command.
- **No queue while there is no connection and no resending on reconnecting.** With the factory values,
  `ioredis` keeps the commands it could not send and resends them on coming back, also those it already gave
  up as failed because of their deadline: a "failed" `SET NX` could be applied later, a claim half done. With
  `enableOfflineQueue: false` and `autoResendUnfulfilledCommands: false` none of that happens. Whoever arrives
  with the connection down waits, along with the others, for it to be ready (with the connect deadline) and
  fails visibly if it does not get there.
- **It reconnects by itself**, with a wait that grows from 50 ms in steps of 50 ms up to a quarter of the connect
  deadline: an operation waiting for the connection gets to see several attempts, and a Redis that comes back
  is noticed soon. There is no 5 s client wait that goes past the connect deadline.
- No `CLIENT SETINFO` or load check (`INFO`) on connecting: fewer commands that could
  be left without a response.
- **The errors**: `AppError` `internal` with reason `storage_operation_timeout` (with `limitMs`) or
  `cache_unavailable`. They do not repeat the address: the address is read with `readRedisUrl` and passed
  to the client in parts; neither the server nor the key come out in a message or in the details.

### 5. Configuration and startup

`packages/core/src/config.ts`: `CACHE_DRIVER=redis` asks for `REDIS_URL` and starts, in server mode and
in serverless mode (`RUN_MODE=serverless`; only `memory` does not serve there). Without `REDIS_URL`, or with a
badly formed one, it does not start and names the variable. The form of the address is read in a single place
(`packages/core/src/redis-url.ts`, `readRedisUrl`) used by the configuration and the adapter, so what
the configuration takes as good is what the adapter can open: `redis://` or `rediss://`,
optional user and key (the key is written encoded if it contains `@`, `/` or `:`), port 1 to
65535, database `/N`, without parameters or fragment. **The message does not repeat what was written**, and a test
checks it with invented keys in the configuration, in the app's startup and in the adapter. The
key lives only in `REDIS_URL`, and the log already hides `redis://` and `rediss://` addresses
(`log.test.ts`).

Building the cache **does not connect**: the first operation opens the connection (`lazyConnect`). Importing the
module, `pnpm build` and startup do not open a socket, and a Redis that is not there does not prevent starting:
operations fail visibly until it comes back. `createCacheFromConfig` returns the adapter as
is; it is **not** wrapped in `createDeadlineCache` (ADR 0083).

### 6. The installation

- `docs/installation.md` (section 2, [Caching in Redis](../installation.md#caching-in-redis-optional)) and `docs/deployment/server.md` say how to
  use it, with which Redis (a single one, tested with 7), why with a key (connectors reach internal
  networks by default) and what happens if it does not respond. `docs/deployment/serverless.md` and
  `deploy/serverless/serverless.env.example` mention it.
- `deploy/server/compose.yaml`: an **optional** `redis` service (`profiles: ["redis"]`, which is
  switched on with `COMPOSE_PROFILES=redis` in `.env`), with the image pinned (`redis:7.4.12-alpine`),
  without ports to the outside, which **does not start without `REDIS_PASSWORD`**, saves nothing to disk and with
  a memory cap (`REDIS_MAXMEMORY`, 256 MB) that evicts the least used. Nothing depends on it: with
  `CACHE_DRIVER=postgres` (the factory value) the compose does the usual. The app receives
  `CACHE_DRIVER`, `REDIS_URL` and the three deadlines from `.env`, and `deploy-config.test.ts` checks that
  every `REDIS_*` variable of the configuration reaches the `app` service (the class of serious failure the
  review found with the `DATABASE_*` ones).

### 7. A missing generation is never worth what it was worth before (fix in `query-cache.ts`)

The invalidation generations (`qepoch/<espacio>/…`, ADR 0041) live in the cache, not in the database.
Until here a missing one was read as `"0"`, the same value with which the results
before the first invalidation were saved. In Postgres a generation is only missing if it expired or if someone
deletes it; **in Redis the cache itself can evict it for lack of memory, with whatever policy
that installation has**, and then what was invalidated had a key again and was delivered. It is a failure
of "correct cache" (an F1 criterion), not just of one query extra.

The cause is that "missing" was worth an already used value. It is not fixed with the Redis memory
policy (the compose is not what each client installs): the cause is removed. `readEpochs`
(`apps/web/src/server/query-cache.ts`), the only one that reads them, **creates a new random generation
when it is missing**, with `setIfAbsent`: if two instances do it at once, one wins and both use the
same. What was saved under any previous generation no longer matches any key and goes by its
expiry. Losing a generation costs the same as an invalidation: computing again. It holds the same with
the three adapters (memory, Postgres and Redis), because it only uses the contract (`get` and
`setIfAbsent`); there is no Redis code there.

- The generation created lives `QUERY_CACHE_MAX_AGE_HOURS` maximum (8760 h) plus one hour, more than
  a result lives; nothing depends on that: if it expired earlier, the next read creates another.
- If after three attempts one is not agreed (another instance creates it and it is lost, every time), or what
  is saved is not a text, `readEpochs` fails with `cache_epoch_unreadable` and the query goes on
  **without cache**, as with any other cache failure. Never a fixed value.
- It changes what is saved: an installation that upgrades sees the first read of each scope create its
  generation (one more write, once), and what was saved before with `"0"` is left without a key: it is
  computed again once, never delivered. No migration or document conversion (the cache can be
  emptied without losing data, ADR 0075).
- It does not touch `query-run*.ts` (sensitive route) or `result-cache.ts`: `readEpochs` keeps its
  signature and is the one `query-run-cache.ts` already called.
- Tests (`query-cache.test.ts`): with Postgres and with Redis, saving a result, invalidating, deleting
  the generations (the same as an eviction) and asking again does not deliver what was there before, and two
  instances agree on the new one; it fails with the previous code (`Expected: "source", Received:
  "cache"`). Besides: the first read creates random values (memory and Postgres), a loss gives
  never-used values, 24 reads at once from two instances agree on the same, and without agreement
  it fails visibly.

## What it assumes, and what happens if it fails

- **A single Redis server** (not Redis Cluster), version 7 (the tested one; earlier ones were not
  tested: reading `TIME` in a script that then writes asks for effects replication). If it
  were a cluster, the scripts are still valid (one key per script), but `prune()` goes through a single
  node. Nothing serious happens: whatever is left expires by itself.
- **What is lost is only cache.** If Redis restarts without persistence or evicts keys for
  lack of memory, saved results are lost (they are computed again), claims (two
  instances can compute the same at once, which is what ADR 0041 already accepted: "one query
  extra, never someone else's result") and invalidation generations: a missing one is created new
  (point 7), so losing it costs the same as an invalidation and never delivers what was invalidated.
  The first version of this ADR did not say it well: it assumed the generations lived in the database.
- **One Redis database per installation.** The key prefix is fixed (`mixto:cache:`). The cache's keys
  (`qres/`, `qflight/`, `qepoch/<espacio>/…`) carry `uuidv7` identifiers, so two
  unrelated installations sharing a Redis do not collide. A **copy restored from the
  backup of another installation** (a test one made with the backup of the real one) has the same
  identifiers: if both point to the same Redis and the same database, they share saved
  results, invalidation generations and claims, and one can deliver what the other computed.
  It is assumed that each installation has its own Redis or Redis database (`/<número>` in `REDIS_URL`);
  `docs/installation.md` says so. There is nothing in the code that checks it, and if it fails no saved
  data is lost or corrupted: it is the cache that delivers something foreign until it expires or is
  invalidated. A configurable prefix would solve it without changing database (see below).
- **Bytes already sent to a Redis that was not answering may be executed when it wakes**
  (the response was lost, not the command). No client can prevent it. For a claim it is a
  claim set that nobody computes, of its owner (whoever asked for it can still renew or release it)
  and that expires by itself at its deadline. Never lost or changed data. A test shows it with an
  intermediary that lets the command through and holds back the response.
- **The per-command deadline assumes that a healthy operation takes less than it.** If it takes longer, it fails
  visibly and the connection is closed and reopened. A very large value over a slow network asks for raising
  `REDIS_COMMAND_TIMEOUT_SECONDS`.
- **Redis's clock is the primary server's.** A change of primary with different clocks moves
  the expiry by the difference: at most one claim or one entry more or less.

## Tests

- `packages/platform/src/cache/redis.test.ts` (49 cases with Redis): the **whole conformance
  suite** against Redis, without changing any of its tests (with two instances, `sibling`); Redis's
  clock (the saved expiry lies between two reads of the server's `TIME`, the key's
  deadline, and the process clock moved forward a year or back two changes nothing); what
  expires Redis deletes by itself; twenty-five rounds of ten clients at once on a claim (only one
  wins, only its owner renews and releases); the scripts are reloaded after `SCRIPT FLUSH`; the
  cleanup with a prefix with pattern signs and in batches (1300 entries); the cache built from
  the configuration in server mode and serverless mode; and, with a TCP intermediary, "a Redis that
  does not respond": it fails by its deadline and closes its connection, what was not answered is not applied afterwards,
  the claim whose response was lost stays set and is its owner's, a server that accepts and does not
  answer, a down Redis that comes back and many operations at once with the connection down (without
  piling up listeners).
- `packages/platform/src/result-cache/result-cache-redis.test.ts`: "a renewal that never
  responds" with the result cache over a stopped Redis: the result cache's deadline is
  left at one minute, so only the client's can cut the renewal and release its connection;
  whoever computes delivers and leaves the claim free.
- `packages/core`: the configuration (`config.test.ts`, `redis-url.test.ts`): it starts with Redis,
  asks for the address, validates it without repeating it and validates the three deadlines.
- `apps/web`: `instrumentation-node.test.ts` (startup in server and serverless mode, and rejection of
  a bad address without repeating the key), `deploy-config.test.ts` (the compose and the serverless
  example) and `e2e/arranque-redis.spec.ts` (the real `standalone` output, in both modes:
  it serves, a task call uses the cache and leaves a connection in Redis; with a bad address it does not
  start and does not repeat the key).
- Without `TEST_REDIS_URL` the tests that ask for Redis are skipped, like the S3 ones without `TEST_S3_*`, unless
  the run requires Redis (`MIXTO_TEST_REQUIRE_SERVICES=redis`): then they fail saying what
  is missing ([ADR 0107](0107-real-service-suites-are-not-skipped-silently.md)). CI brings up
  a Redis like the Postgres one (jobs `test` and `flows`) and requires it. `turbo.json` lets
  `TEST_REDIS_URL` through to the tests: without it turbo removed it and all the Redis suites were
  skipped, also in CI.
- **Without the deadline, they go red.** Removed one at a time (without leaving them in the repo): without `commandTimeout` or
  `socketTimeout`, the four "does not respond" tests and that of the result cache do not return and
  fall by the test's own deadline; with only `commandTimeout` (without `socketTimeout`) those
  that look that the connection closed fail; with the factory queue and resending, the one that looks that what
  is held back is not applied afterwards fails.

## For the tasks that follow

- Whoever saves data in the cache and reads its absence as a value ("there is no generation, it is 0")
  has to consider that the cache can lose keys without warning (Redis evicts them): an absence
  can never be worth a value already used. A new one is created, like `readEpochs` (point 7).
- **Another change** (the direct path of the cache dates at the start) touches `result-cache.ts`. This ADR did not
  touch that file: no change here asks for it.
- Whoever saves something in the cache with a new key validates it with the `assert*` of `types.ts`: the
  Redis adapter does it the same as the other two.
- Whoever reads the cache from a request keeps using `createDeadlineCache` (ADR 0083). With Redis there are
  two deadlines: the client's (releases the connection) and that of that wrapper (stops waiting).
- One more adapter that leaves expiry to the service follows this same path: expiry saved
  next to the value, a "now" the script receives or reads from the service, and the suite untouched.
- If `prune()` ever weighs (a great many keys), it is changed to a list of keys with a deadline
  (`ZSET` by expiry) without touching the contract; today it is not needed.
- A configurable key prefix (`REDIS_KEY_PREFIX`), which would allow a restored copy or a
  Redis shared with other applications without changing database, remains open (proposal): today the
  prefix is that of the code.
