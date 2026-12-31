# 0045. Shared connection cap for the store and leak control in tests

Phase and task: Maintenance

Date: 2026-11-19. Status: the builder's proposal, reviewed (see "Changes from the review"). Maintenance.

## What was happening

When running `TURBO_FORCE=true pnpm test` against the test Postgres (100 connections, 3 reserved for the
superuser, that is, 97 available to unprivileged roles), tests failed intermittently with
`"The store ran out of a resource"`
(`remaining connection slots are reserved for roles with the SUPERUSER attribute`), above all in
`query-cache-files.test.ts` and `packages/platform/src/materialization/postgres.test.ts`.

Measuring `pg_stat_activity` package by package and with the whole repo running at once showed two
causes, the first a real product defect:

1. **Product defect in `PostgresMaterializationStore`
   (`packages/platform/src/materialization/postgres.ts`).** The store kept an uncapped
   `Map<string, Pool>` with its own pool of up to `readerPoolMax` connections (`DATABASE_POOL_MAX`, 10
   by default in production) **for each space**. Each space queried left its idle connections open for
   10 s, and its `Pool` stayed in memory until the store was closed or the space deleted. In an
   installation with dozens of spaces queried within a short window (or in tests that create one space
   per case), the store multiplied `DATABASE_POOL_MAX` by the number of spaces and exhausted Postgres.
   In `@mixto/platform` alone, `postgres.test.ts` opened up to ~40 idle `mixto_reader_*` connections at
   once (81 different roles), taking the package to a peak of 46 connections.
2. **Uncapped concurrency in `apps/web` and tests that left connections open until close.** In
   `apps/web`, 30 of the 58 files create their own test database (`poolMax: 4`, up to 12 in
   `query-cache.test.ts`). Without a thread cap, Vitest opened as many threads as cores and `apps/web`
   alone reached 45 connections. Together, the four packages with a database added up to 115 in
   individual peaks and reached 96 simultaneous connections (+1 from the monitor = 97, the exact limit
   for `mixto_reader_*` roles). In addition, `createTestDatabase().drop()` used
   `DROP DATABASE ... WITH (FORCE)` without checking whether any connection was still open, hiding
   possible leaks.

## Decision

1. **Shared cap on read connections in the product
   (`packages/platform/src/materialization/reader-pool.ts`).** The unbounded `Map<string, Pool>` is
   replaced by `createReaderPool`, a pool shared among all the store's read roles with a global cap of
   `readerPoolMax` (in production still `DATABASE_POOL_MAX`, without new variables).
   - It keeps ADR 0033's isolation: a connection from one space is never reused in another.
   - If a query from another space arrives and the cap is full, it first closes the oldest idle
     connection (LRU) and waits for it to close before opening the new one.
   - If all connections are active, the new request waits its turn with the same connection timeout
     (`10 s`) and honoring `AbortSignal`. (The review changed the queue order and the error when the
     timeout runs out: see "Changes from the review".)
   - Idle connections are still closed after 10 s without use.
2. **Automatic detection of open connections in `createTestDatabase().drop()`
   (`packages/db/src/test-database.ts`).** After closing the main pool and before dropping the database,
   `drop()` queries `pg_stat_activity` (with a short margin of up to 250 ms so Postgres finishes
   collecting already closed sockets). If any connection to that test database is still open, it drops
   the database anyway in `finally`, so as not to leave junk behind, and makes `drop()` fail with the
   details of user, state, application and query. `createTestDatabase` was also protected with
   `try/finally` so as not to leave administrative clients or orphan databases if creation or migrations
   fail.
3. **Thread cap in `apps/web/vitest.config.ts` (`maxWorkers: 4`).** Without touching `max_connections`
   (still 100) or removing Turbo's parallelism between packages, `maxWorkers: 4` bounds `apps/web`
   regardless of the machine's core count (from 45 to 23 peak connections).
4. **Cleanup in `packages/platform/src/materialization/postgres.test.ts`.** The extra store instances
   created inside four tests are closed when their test ends, and the two tests that leave a `pg_sleep`
   running on the server after cancelling or closing midway terminate that backend when the assertion
   finishes.

## Measurement (before and after)

Against Postgres 16 with `max_connections = 100` (`superuser_reserved_connections = 3`):

| Scope                              | Peak before | Peak after                                       |
| ---------------------------------- | ----------- | ------------------------------------------------ |
| `@mixto/db`                        | 13          | 15                                               |
| `@mixto/platform`                  | 46          | 18                                               |
| `@mixto/connector-postgres`        | 11          | 11                                               |
| `@mixto/web`                       | 45          | 23                                               |
| `TURBO_FORCE=true pnpm test` whole | 96 (failed) | 46–49 (10/10 green)                              |
| …with the cleanup of ADR 0053      | —           | 55–72 (5/5 green; `main` on the same day: 42–59) |

## Remaining risk

If in production a single process has many spaces querying at once beyond `DATABASE_POOL_MAX`, the extra
queries wait their turn in the store's read queue (as already happens with the app's main pool) instead
of bringing down the database. It is worth reviewing whether to separate `MATERIALIZATION_POOL_MAX` from
`DATABASE_POOL_MAX` in task 24 (installation limits).

## Changes from the review

Review in another session, with Fable 5.2 and high effort, on 2026-11-19. The store is an N4 piece
(ADR 0033) and was reviewed as such. Anything marked as a proposal was not requested.

### What was confirmed

- **The isolation holds.** A connection is only reused for the role it was opened with, both when taken
  from idle and when handed to a waiter, and a connection in use is never evicted. Tested with two
  spaces that have a table with the same name and different data, with cap 1 and 2: 40 crossed and
  simultaneous queries, each ran with its role (`current_user`) and saw only its own data; the
  connection handed to a waiter of the same space arrives clean (`discard all`); it does not reach a
  waiter of another space: it is closed and they open their own; a half-done read finishes completely
  while the other space waits; and when a half-done read is cancelled, the one waiting comes in with its
  role.
- **No request was found that needs two connections at once.** The product opens store sessions in a
  single place (`query-run.ts`) and does not hold an app connection while waiting for a read one. The
  app's 50 file and cache tests (`files*.test.ts`, `query-cache-files.test.ts`) pass the same with the
  app pool and the read cap both at 2 (the value in the serverless example) and both at 1. The
  end-to-end walkthroughs run with the default values.
- **In serverless, how connections live does not change:** a paused function keeps its idle ones until
  it wakes up, as before. What changes is the total per function, which goes from `DATABASE_POOL_MAX`
  for each space queried plus the app's, to twice `DATABASE_POOL_MAX`.
- **The peak went down.** Measured here with the same script (peak of client connections in
  `pg_stat_activity`, every 50 ms, over ten runs of `TURBO_FORCE=true pnpm test`):

  | Code                                     | Total peak | Read peak | Green runs |
  | ---------------------------------------- | ---------- | --------- | ---------- |
  | Before the fix (`768b8f6`)               | 73 to 89   | 19 to 52  | 9 of 10    |
  | The fix as it arrived                    | 46 to 59   | 6 to 8    | 8 of 10    |
  | With the review                          | 46 to 61   | 7 to 8    | 10 of 10   |
  | With the review, without `maxWorkers: 4` | 60 to 64   | 8 to 10   | 3 of 3     |
| With the cleanup of ADR 0053 | 55 to 72 | 8 to 9 | 5 of 5 |
| `main` without it, same script and day | 42 to 59 | 8 to 9 | 5 of 5 |

The "with the review" row is the final commit's. With the review's code there were 27 full runs in
total, all green (three of them with other tests running alongside). The two new rows are from
2026-11-19, another open item: five runs of `TURBO_FORCE=true pnpm test` with the change and five
without it, the same script (sampling the client connections in `pg_stat_activity` every 50 ms, not
counting the monitor) on the same machine. The cleanup adds one connection per test process that has
databases (the owner's, with its session locks): between 17 and 18 at once at the peak (before, `create`
and `drop` each opened their own for an instant). The peak rises by some 13 connections and stays 25
from the limit of 97 (3 of the 100 belong to the superuser); this ADR's cap still holds. The cleanup
also opens one connection per process for a few milliseconds, at startup.

The "before" red was due to test timeouts with the machine loaded, not to connections: in ten runs the
exhaustion did not recur, but the peak stayed 8 from the limit of 97. By package, with the review and
each running alone: `@mixto/db` 15, `@mixto/platform` 23 (it adds a test file with its database),
`@mixto/connector-postgres` 11 and `@mixto/web` 26.

### Serious ones, fixed

1. **The PR's ten green runs did not reproduce: it came out 8 of 10, and both reds came from the fix
   itself.**
   - `drop()`'s leak detector counted any process in the database, including the server's. In one run,
     automatic cleanup (`autovacuum`) entered the freshly loaded table of `files-million.test.ts` just
     as the database was being dropped, and the close failed without anyone having left anything open.
     It was a new source of intermittent reds, exactly what the issue asked to remove. Now only client
     connections count (`leakedConnections`, with its test).
   - The detector's two new tests create their database inside the test, with the default 5-second
     timeout; with the whole repo running and the machine loaded, one went over. Now they have 30
     seconds, like the `beforeAll`s that create a database.
2. **Evicting a connection could leave the requester hung, with no timeout and deaf to cancellation, and
   lose the slot forever.** The pool waited for the evicted connection to finish closing
   (`await client.end()`). With a network that stops responding, that close never ends: tested with a
   freezing middlebox, the next open was still hung after 4 seconds with cancellation already requested,
   and with cap 1 the following query failed even though the network was back, because the only slot was
   still taken. Now each connection has its socket at hand and closing has a timeout (2 seconds): if it
   does not finish, the socket is cut. Waiting for that close honors cancellation, and the slot is
   returned once the close has finished.
3. **When a space was deleted, its in-use connection survived and was handed out again.** `evictRole`
   only closed idle connections. A session open during `dropWorkspace` returned its connection to the
   pool afterwards, with a role that no longer exists; if the space was prepared again, its queries went
   through that connection and failed (`relation "datos" does not exist`), and while it kept being used
   it was never closed. It does not cross data (the dropped role cannot read anything), but it is a
   connection that survives deletion. Before the fix, the role's whole pool was closed. Now the role's
   in-use connections are marked and closed when released, and `dropWorkspace` retires them again after
   dropping the role, in case a session opened a connection in between.
### Minor ones, fixed

- **A space with many queries left the others waiting behind its own queue.** Before the fix each space
  had its pool and did not depend on the others. With the shared cap and first-come order, tested with
  cap 2: a space with two open sessions left another waiting 10 seconds only to fail, and if the first
  had waiting requests, they all went first. It is not a hang (it has a timeout and an error), but it is
  something the fix brought. Two changes (**proposal**):
  - When a connection is released, the waiter of the space holding the fewest connections goes first,
    and among equals whoever arrived first. A space that occupies the whole cap no longer puts the
    others at the back of its queue.
  - A waiter that does not get in within its timeout fails with its own error, "The store has no free
    connections", instead of the library's bare text. The class is still `unavailable`, as before the
    fix: it is the one that tells the person "try again later". (`limit_exceeded` was tried and
    discarded: its text says the query exceeded a limit, and the query did nothing wrong.)

  What is **not** solved here: there is no minimum per space. If a space has all the connections busy
  with long queries, another waits until one finishes or until its 10 seconds run out. See "What remains
  open".
- The store's `close()` returned without waiting for open sessions, which kept their connection; before
  (`pool.end()`) it waited. With the leak detector this was a race against its 250 ms margin. Now it
  finishes when the last connection in use has been released and closed.
- Three documents still said the old thing: `docs/deployment/serverless.md` ("each role opens at most
  `DATABASE_POOL_MAX` connections"), `docs/installation.md` (the total per instance is now twice
  `DATABASE_POOL_MAX`: the app's plus the read ones) and ADR 0033 ("one pool per role"). Brought up to
  date. There is no new variable, so the environment examples do not change.

### After Codex's review of another change (`dbfb65e`)

A Codex finding on the PR, fixed that same 2026-11-19 in commit `dbfb65e`, which changed
`reader-pool.ts` and its test (noted here because the ADR said something else):

- **The slot of a closing connection stays taken until it finishes closing.** When closing a connection
  because it was idle, because it dropped while idle, because its space was retired or because it was
  cancelled midway through opening, the pool counted its slot as free immediately: the next request
  opened another while the old one still existed, and for a while there were more connections than the
  cap. Now the slot is kept until the close finishes, or until the close timeout (2 s), which cuts the
  socket. Eviction already did it this way. What is said above ("the slot is returned once the close has
  finished") now holds for all closes, not only eviction.
- **The exception, on purpose:** a connection released with an error or by cancellation still frees its
  slot immediately. What was running may continue on the server until its timeout (ADR 0033, "Canceling
  does not cut on the server"), and waiting for that close would slow down the others without shortening
  it. So the cap is on this side: for a while the server may have more read connections than the cap.
  (It changed with [ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md): when releasing with
  an error, the pool asks the database to cut what was running, and the slot waits for the close as with
  the others. The server goes over the cap only while the cut arrives, a matter of milliseconds.)
- **Six new tests** in `reader-pool.test.ts`, with a slow network only for the old connection: four
  slow-close cases (for being idle, because it dropped while idle, because its space was retired while
  idle and because it was retired while in use), the one cancelled midway through opening and the close
  timeout. The comment at the top of `reader-pool.ts` was rewritten with the exception.

### Noted, not changed

- **The cap is on this side, not the server's.** Cancelling frees the slot immediately and the query
  keeps running on the server until its timeout (ADR 0033, "Canceling does not cut on the server").
  Measured: with cap 2, six `pg_sleep`s cancelled one after another left six read connections active on
  the server. This fix did not introduce it, but it is the remaining way to exhaust the database from
  the product. The two `pg_terminate_backend` lines the fix added to `postgres.test.ts` are there for
  this: they cut the cancelled `pg_sleep` so the leak detector does not see it. They do not loosen any
  assertion (they come after), but they hide this cost in the tests. (Resolved in [ADR
0069](0069-cancellation-with-its-row-and-on-the-server.md): after a moment, the cap holds on the
  server too, and the two `pg_terminate_backend`s are gone.)
- **`maxWorkers: 4` is not needed to pass; it gives margin.** Without it the peak rises from 46–61 to
  60–64 and the full run drops from some 40 to some 30 seconds on a 12-core machine. It does not hide
  anything: without it there were no reds. It stays.
- `createTestDatabase` gained a `poolMax` option that nobody uses. **Removed** on 2026-11-19;
  `createDatabase` in `client.ts` keeps its own, which is used.
- To be able to cut a close that never finishes, the pool itself creates each connection's socket
  (`node:net`), the same kind the library creates by default in Node. If the store ever runs in an
  environment without `node:net`, that is the place to change.
- With the cap full and several spaces taking turns, each query opens a new connection (with its
  password login): that is the price of not exceeding the cap.
- A test run cut off midway leaves orphan `mixto_test_*` databases and `mixto_reader_*` roles in the
  test Postgres. This predates the fix. **Resolved** on 2026-11-19, with the cleanup of [ADR
0053](0053-cleanup-of-orphan-test-databases-and-roles.md).

### What remains open

- **Proposal, for task 24:** a separate read cap (`MATERIALIZATION_POOL_MAX`; today it is
  `DATABASE_POOL_MAX`) and a per-space maximum within it, so that no space can occupy all of an
  instance's read connections.
- **Proposal, for the queue (ADR 0033 left it noted for task 11):** cut on the server when cancelling
  (`pg_cancel_backend` from the same role), or have the database itself notice a client that left
  (`client_connection_check_interval` inside the read transaction). With that the cap would also hold on
  the server side and the two `pg_terminate_backend`s in the tests would be unnecessary. (Done in [ADR
0069](0069-cancellation-with-its-row-and-on-the-server.md), with the protocol's cancel request. It
  explains why not the other two.)
- ~~**Proposal:** remove the unused `poolMax` option of `createTestDatabase`, and have a cut-off run
  clean up its databases and roles.~~ Done in [ADR
0053](0053-cleanup-of-orphan-test-databases-and-roles.md).

### How what came out of the review is tested

`packages/platform/src/materialization/reader-pool.test.ts` (13 tests, against a real Postgres): the
crossings with cap 1 and 2, the handover to a waiter, the half-done read, cancellation with another
waiting, deleting a space with an open session, the sharing out of the wait, the error when the timeout
runs out, cancellation while waiting and while the connection is opening, eviction with the network
frozen, the close that waits and the close for being idle. With the pool as it arrived, five fail: those
for serious ones 2 and 3, the two for sharing out the wait and the close one.
`packages/db/src/test-database.test.ts` adds the detector's tests. Also checked by hand, without leaving
it in the repo: an unclosed store in `files.test.ts` makes `drop()` fail with the details of both
connections.

## How the cap of the run is shared out ([ADR 0086](0086-connection-cap-for-the-whole-test-run.md))

What this ADR bounded (the store's read pool, `maxWorkers: 4`, tests that open only what they need)
bounded each piece separately, and nothing bounded the sum: the peak of the whole run reached 90 of the
97 connections. Since another change the tests' cap covers **the whole run** and is set by the test
Postgres, not by the per-package split:

- **72 slots** of the 97 client connections. The other 25 are the margin for what the gate does not
  count: the attempts of whoever is waiting (milliseconds), a measurement's monitor, a manual `psql`.
- **They are shared out per test file**, not per package: each file takes a whole reservation before
  starting, all or nothing (its maximum connections plus that of its own reservation), and releases it
  when it finishes. 8 per file by default; those that need more (measured) declare it in their package's
  `vitest.config.ts`. Whatever the order or the number of threads or packages at once, the sum of the
  reservations does not exceed 72.
- **The count** is in `pg.Client`'s `connect`: a file that opens more than it reserved fails with an
  error naming the file, and does not ask for new slots midway.
- **A test that finds the cap full waits its turn, it does not fail**: it waits before starting, outside
  any test timeout.
- `maxWorkers: 4` **stays**, but no longer for the connections: it is for concurrent CPU work. This
  ADR's "Measurement" table predates the gate; the one from after is in ADR 0086.
