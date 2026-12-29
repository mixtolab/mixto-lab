# 0045. Shared connection cap for the store and leak control in tests

Date: 2026-11-19. Status: the builder's proposal, reviewed (see "Changes from the review").
Maintenance.

## What was happening

On running `TURBO_FORCE=true pnpm test` against the test Postgres (100 connections, 3 reserved
for the superuser, that is, 97 available to roles without privileges), the tests failed
intermittently with `"The store ran out of a resource"` (`remaining connection slots are reserved for
roles with the SUPERUSER attribute`), above all in `query-cache-files.test.ts` and
`packages/platform/src/materialization/postgres.test.ts`.

On measuring `pg_stat_activity` package by package and with the whole repo running at once, two
causes showed, the first a real defect of the product:

1. **Product defect in `PostgresMaterializationStore` (`packages/platform/src/materialization/postgres.ts`).**
   The store kept a `Map<string, Pool>` without a cap with its own pool of up to `readerPoolMax`
   connections (`DATABASE_POOL_MAX`, 10 by default in production) **for each space**. Each
   space queried left its idle connections open for 10 s and its `Pool` retained
   in memory until the store was closed or the space deleted. In an installation with dozens of
   spaces queried in a short window (or in tests that create a space per case), the
   store multiplied `DATABASE_POOL_MAX` by the number of spaces and exhausted Postgres.
   In `@mixto/platform` alone, `postgres.test.ts` opened up to ~40 idle `mixto_reader_*`
   connections at once (81 different roles), taking the package to a peak of 46 connections.
2. **Uncapped concurrency in `apps/web` and tests that left connections open until close.**
   In `apps/web`, 30 of the 58 files create their own test database (`poolMax: 4`, up to 12 in
   `query-cache.test.ts`). Without a thread cap, Vitest opened as many threads as cores and `apps/web`
   alone reached 45 connections. Together, the four packages with a database added up to 115 in
   individual peaks and reached 96 simultaneous connections (+1 of the monitor = 97, the exact limit
   for `mixto_reader_*` roles). Besides, `createTestDatabase().drop()` used `DROP DATABASE ... WITH
   (FORCE)` without checking whether some connection was still open, covering up possible leaks.

## Decision

1. **Shared cap of read connections in the product (`packages/platform/src/materialization/reader-pool.ts`).**
   The unbounded `Map<string, Pool>` is replaced by `createReaderPool`, a pool shared among
   all the store's read roles with global cap `readerPoolMax` (in production it is still
   `DATABASE_POOL_MAX`, without new variables).
   - It keeps the isolation of ADR 0033: a connection of one space is never reused in another.
   - If a query of another space arrives and the cap is full, it first closes the oldest idle
     connection (LRU) and waits for it to close before opening the new one.
   - If all connections are active, the new request waits its turn with the same connection
     deadline (`10 s`) and respecting `AbortSignal`. (The review changed the order of the queue and
     the error on running out of the deadline: see "Changes from the review".)
   - Idle connections are still closed after 10 s without use.
2. **Automatic detection of open connections in `createTestDatabase().drop()` (`packages/db/src/test-database.ts`).**
   After closing the main pool and before deleting the database, `drop()` queries
   `pg_stat_activity` (with a short margin of up to 250 ms so Postgres finishes collecting
   already closed sockets). If any connection to that test database is left open, it deletes the database anyway
   in `finally` so as not to leave trash and makes `drop()` fail with the detail of user, state,
   application and query. `createTestDatabase` was also protected with `try/finally` so as not to leave
   administrative clients or orphan databases if creation or migrations fail.
3. **Thread cap in `apps/web/vitest.config.ts` (`maxWorkers: 4`).**
   Without touching `max_connections` (still 100) or removing Turbo's parallelism between packages,
   `maxWorkers: 4` bounds `apps/web` independently of the machine's number of cores
   (from 45 to 23 peak connections).
4. **Cleanup in `packages/platform/src/materialization/postgres.test.ts`.**
   The extra store instances created inside four tests are closed when their
   test ends, and the two tests that leave a `pg_sleep` running on the server after canceling or
   closing in progress terminate that backend when the assertion ends.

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

If in production a single process has many spaces querying at once beyond
`DATABASE_POOL_MAX`, the additional queries wait their turn in the store's read queue
(as already happens with the app's main pool) instead of bringing down the database. It is worth reviewing whether
to separate `MATERIALIZATION_POOL_MAX` from `DATABASE_POOL_MAX` in task 24 (installation
limits).

## Changes from the review

Review in another session, with Fable 5.2 and high effort, on 2026-11-19. The store is an N4 piece
(ADR 0033) and was reviewed as such. What is marked as a proposal was not asked for.

### What was confirmed

- **The isolation holds.** A connection is only reused for the role it came in with, both
  on taking it from idle and on passing it to whoever waits, and a connection in use is never evicted.
  Tested with two spaces that have a table of the same name and different data, with cap 1 and
  2: 40 crossed and simultaneous queries, each came out with its role (`current_user`) and saw only its
  own; the connection passed to whoever waits for the same space arrives clean (`discard all`); it
  does not reach whoever waits for another space, it is closed and they open their own; a half-done read
  finishes whole while the other space waits; and on canceling a half-done read, the one that
  was waiting comes in with its role.
- **No request appeared that needs two connections at once.** The product opens store
  sessions in a single place (`query-run.ts`) and does not hold an app connection while
  waiting for a read one. The app's 50 tests of files and cache (`files*.test.ts`,
  `query-cache-files.test.ts`) pass the same with the app's pool and the read cap both at
  2 (the value of the serverless example) and both at 1. The end-to-end walks run
  with the default values.
- **In serverless how connections live does not change:** a paused function keeps the ones it
  has idle until it wakes up, the same as before. The total per function changes, which goes from
  `DATABASE_POOL_MAX` for each space queried plus the app's, to twice
  `DATABASE_POOL_MAX`.
- **The peak went down.** Measured here with the same script (peak of client connections in
  `pg_stat_activity`, every 50 ms, in ten runs of `TURBO_FORCE=true pnpm test`):

  | Code                                     | Total peak | Read peak | Green runs |
  | ---------------------------------------- | ---------- | --------- | ---------- |
  | Before the fix (`768b8f6`)               | 73 to 89   | 19 to 52  | 9 of 10    |
  | The fix as it arrived                    | 46 to 59   | 6 to 8    | 8 of 10    |
  | With the review                          | 46 to 61   | 7 to 8    | 10 of 10   |
  | With the review, without `maxWorkers: 4` | 60 to 64   | 8 to 10   | 3 of 3     |
| With the cleanup of ADR 0053 | 55 to 72 | 8 to 9 | 5 of 5 |
| `main` without it, same script and day | 42 to 59 | 8 to 9 | 5 of 5 |

The "with the review" row is that of the final commit. With the review's code there were in total 27
full runs, all green (three of them with other tests running alongside).
The two new rows are of 2026-11-19, another pending item: five runs of `TURBO_FORCE=true pnpm
  test` with and five without the change, the same script (sampling every 50 ms of the client
connections of `pg_stat_activity`, not counting the monitor) and on the same machine. The cleanup adds
one connection per test process that has databases (the owner's, with its session
locks): between 17 and 18 at once at the peak (before, `create` and `drop` each opened their own for an
instant).
The peak rises some 13 connections and stays 25 from the limit of 97 (3 of the 100 are the
superuser's); this ADR's cap still holds. The cleanup also opens one connection per
process for a few milliseconds, at the start.

The red of "before" was due to test deadlines with the machine loaded, not connections: in ten
runs the exhaustion did not repeat, but the peak stayed 8 from the limit of 97. By package,
with the review and each running alone: `@mixto/db` 15, `@mixto/platform` 23 (it adds a test
file with its database), `@mixto/connector-postgres` 11 and `@mixto/web` 26.

### Serious ones, fixed

1. **The PR's ten green runs did not repeat: 8 of 10 came out, and the two reds came
   from the fix itself.**
   - The leak detector of `drop()` counted any process that was in the database, also
     the server's. In one run, the automatic cleanup (`autovacuum`) entered the newly
     loaded table of `files-million.test.ts` just as the database was being deleted, and the close failed without
     anyone having left anything open. It was a new source of intermittent reds, just what
     the issue asked to remove. Now only client connections count
     (`leakedConnections`, with its test).
   - The detector's two new tests create their database inside the test, with the default deadline
     of 5 seconds; with the whole repo running and the machine loaded, one went over. Now
     they have 30 seconds, like the `beforeAll`s that create a database.
2. **Evicting a connection could hang whoever was asking, without deadline and without hearing the cancellation, and
   lose the slot forever.** The pool waited for the evicted connection to finish
   closing (`await client.end()`). With a network that stops answering, that close does not end:
   tested with a middle step that freezes, the following opening was still hung at 4
   seconds with the cancellation already requested, and with cap 1 the query that came after failed even though
   the network had already come back, because the only slot was still taken. Now each connection has its socket at hand and closing has a deadline (2 seconds): if it does not
   end, the socket is cut. The wait for that close hears the cancellation, and the slot comes back
   when the close has ended.
3. **On deleting a space, its connection in use survived and was handed out again.** `evictRole`
   only closed idle connections. A session open during `dropWorkspace` returned
   its connection to the pool afterwards, with a role that no longer exists; if the space was prepared again,
   its queries came in through that connection and failed (`relation "datos" does not exist`), and
   while it was used it was never closed. It does not cross data (the deleted role cannot read anything), but it is
   a connection that survives the deletion. Before the fix the role's pool was closed whole.
   Now the role's connections in use are marked and closed on being released, and
   `dropWorkspace` retires again after deleting the role, in case a session opened a connection
   in between.
### Minor ones, fixed

- **A space with many queries left the others waiting behind its own queue.** Before
  the fix each space had its pool and did not depend on the others. With the shared cap and the
  queue in order of arrival, tested with cap 2: a space with two open sessions left another
  waiting 10 seconds only to fail, and if the first had requests waiting, they all went
  first. It is not a hang (it has a deadline and an error), but it is something the fix brought. Two changes
  (**proposal**):
  - On a connection being released, whoever waits for the space with the fewest connections
    taken goes first, and among equals the one who arrived first. A space that occupies the whole cap no longer puts
    the others at the end of its queue.
  - Whoever waits and does not get in by their deadline fails with an error of its own, "The store has no free
    connections", instead of the library's loose text. The class is still `unavailable`,
    as before the fix: it is the one that tells the person "try again later".
    (`limit_exceeded` was tried and discarded: its text says the query passed a limit, and the
    query did nothing wrong.)

  What is **not** solved here: there is no minimum per space. If a space has all the
  connections occupied with long queries, another waits until one ends or until its 10
  seconds. See "What remains open".
- The store's `close()` returned without waiting for open sessions, which kept their connection;
  before (`pool.end()`) it waited. With the leak detector that was a race against its margin of
  250 ms. Now it ends when the last connection in use was released and closed.
- Three documents were left saying what was before: `docs/deployment/serverless.md` ("each role opens
  at most `DATABASE_POOL_MAX` connections"), `docs/installation.md` (the total per instance is now
  twice `DATABASE_POOL_MAX`: the app's plus the read ones) and ADR 0033 ("one pool
  per role"). Brought up to date. There is no new variable, so the environment examples do not change.

### After Codex's review of another change (`dbfb65e`)

A Codex finding on the PR, fixed on the same 2026-11-19 in commit `dbfb65e`, which changed
`reader-pool.ts` and its test (it is noted here because the ADR said something else):

- **The slot of a connection that is closing stays taken until it finishes closing.** On closing a
  connection for being idle, because it dropped while idle, because its space was retired or because it was canceled
  halfway through opening, the pool counted its slot as free immediately: the following request opened another
  while the old one still existed, and for a while there were more connections than the cap. Now the slot
  is kept until the close ends, or until the closing deadline (2 s), which cuts the socket. The
  eviction already did it that way. What was above ("the slot comes back when the close has
  ended") now holds for all closes, not only eviction.
- **The exception, on purpose:** a connection released with error or by cancellation still leaves its
  slot immediately. What was running may go on on the server until its deadline (ADR 0033, "Canceling
  does not cut on the server"), and waiting for that close would slow down the others without shortening it. That is why the
  cap is on this side: for a while the server may have more read connections than the cap.
  (It changed with [ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md): on releasing with error, the pool asks the database to cut what was running,
  and the slot waits for the close as with the others. The server goes over the cap only while
  the cut arrives, in milliseconds.)
- **Six new tests** in `reader-pool.test.ts`, with a slow network only for the old connection:
  four cases of slow close (for being idle, because it dropped while idle, because its space was
  retired while idle and because it was retired in use), the one canceled halfway through opening and the closing deadline. The comment at the start of `reader-pool.ts` was
  rewritten with the exception.

### Noted, without change

- **The cap is on this side, not the server's.** Canceling releases the slot immediately and the
  query goes on on the server until its deadline (ADR 0033, "Canceling does not cut on the server").
  Measured: with cap 2, six `pg_sleep`s canceled one after another left six read connections
  active on the server. This fix did not bring it, but it is the path that remains to exhaust the
  database from the product. The two `pg_terminate_backend` lines the fix added to
  `postgres.test.ts` exist for this: they cut the canceled `pg_sleep` so the leak
  detector does not see it. They do not loosen any assertion (they go after), but they cover up this cost in the
  tests. (Resolved in [ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md): after a moment, the cap holds on the server too, and the
  two `pg_terminate_backend`s are gone.)
- **`maxWorkers: 4` is not needed to pass; it gives margin.** Without it the peak goes from 46–61 to 60–64 and
  the full run goes down from some 40 to some 30 seconds on a 12-core machine. It does not cover
  anything up: without it there were no reds. It stays.
- `createTestDatabase` gained a `poolMax` option nobody uses. **Removed** on 2026-11-19; `createDatabase` in `client.ts` keeps its own, which is used.
- To be able to cut a close that does not end, the pool itself creates each connection's socket
  (`node:net`), the same the library creates by default in Node. If one day the store runs
  in an environment without `node:net`, that is the point to change.
- With the cap full and several spaces taking turns, each query opens a new connection (with its
  login by password): it is the price of not going over the cap.
- A test run cut off halfway leaves orphan `mixto_test_*` databases and `mixto_reader_*`
  roles in the test Postgres. It predates the fix. **Resolved** on
  2026-11-19, with the cleanup of [ADR 0053](0053-cleanup-of-orphan-test-databases-and-roles.md).

### What remains open

- **Proposal, for task 24:** a read cap of its own (`MATERIALIZATION_POOL_MAX`, today it is
  `DATABASE_POOL_MAX`) and a maximum per space within it, so that no space can occupy
  all the read connections of an instance.
- **Proposal, for the queue (ADR 0033 left it noted for task 11):** cut on the server
  on canceling (`pg_cancel_backend` from the same role), or have the database notice by itself the client that
  left (`client_connection_check_interval` inside the read transaction). With that the cap
  would also hold on the server side and the tests' two `pg_terminate_backend`s would be
  unnecessary. (Done in [ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md), with the protocol's cancel request. There it is explained why
  not the other two.)
- ~~**Proposal:** remove the unused `poolMax` option of `createTestDatabase`, and have a cut-off
  run clean up its databases and roles.~~ Done in [ADR 0053](0053-cleanup-of-orphan-test-databases-and-roles.md).

### How what comes from the review is tested

`packages/platform/src/materialization/reader-pool.test.ts` (13 tests, against a real
Postgres): the crossings with cap 1 and 2, the handover to whoever waits, the half-done read, the
cancellation with another waiting, the deletion of a space with an open session, the sharing out of
the wait, the error on running out of the deadline, the cancellation while waiting and while the connection
is opening, the eviction with the network frozen, the close that waits and the close for being idle. With the pool as it arrived five fail: those
of serious ones 2 and 3, the two of the sharing out of the wait and that of the close. `packages/db/src/test-database.test.ts` adds the
detector's. Also checked by hand, without leaving it in the repo: an unclosed store in
`files.test.ts` makes `drop()` fail with the detail of the two connections.

## How the cap of the run is shared out ([ADR 0086](0086-connection-cap-for-the-whole-test-run.md))

What this ADR bounded (the store's read pool, `maxWorkers: 4`, the tests that open just
enough) bounded each piece separately, and nothing bounded the sum: the peak of the whole run reached
90 of the 97 connections. Since another change the tests' cap is of **the whole run** and the test
Postgres sets it, not the per-package share:

- **72 slots** of the 97 client connections. The other 25 are the margin for what the
  gate does not count: the attempts of whoever waits (milliseconds), a measurement's watcher,
  a `psql` by hand.
- **They are shared out by test file**, not by package: each file takes a whole reservation
  before starting, all or nothing (its maximum of connections plus that of its own reservation), and releases it
  when it ends. By default 8 per file; those that need more (measured) declare it in their
  package's `vitest.config.ts`. Whatever the order, the number of threads or of packages at
  once, the sum of the reservations does not exceed 72.
- **The counting** is in `pg.Client`'s `connect`: a file that opens more than it reserved
  fails with an error that names the file, and does not ask for new slots halfway.
- **A test that finds the cap full waits its turn, it does not fail**: it waits before starting,
  outside every test deadline.
- `maxWorkers: 4` **stays**, but no longer for the connections but for the CPU work at
  once. This ADR's "Measurement" table is from before the gate; the one after is in
  ADR 0086.
