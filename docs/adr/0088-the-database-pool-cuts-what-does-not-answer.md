# 0088. The database pool cuts off whatever does not respond

Phase and task: F1

Date: 2026-11-21. Status: accepted, reviewed (see "Changes from the review"). Fix
(level N4), which came out of the review (ADR 0083, "Changes from the review", 3). It touches two
sensitive routes, `packages/db/src/migrate.ts` and `packages/platform/src/materialization/postgres.ts`,
and the pool the whole app uses (`packages/db/src/client.ts` and `pool.ts`): it carries a review of its own.

**Note of 2026-11-24 ([ADR 0134](0134-the-deadline-cut-reaches-the-server.md)).** The serious 2 of the
review was fixed there. When a deadline expires, the caller receives the error as before, and the
connection is withdrawn: the pool asks the database to cancel the statement, with the protocol's cancel
request, delivered before closing the connection, and then says goodbye. The connection's slot goes back
to the pool when the server has released it, so the server does not exceed the cap. Each connection's
session carries `idle_in_transaction_session_timeout` and `tcp_keepalives_*`, for when the request does
not arrive. What this ADR says about a cut statement that keeps running on the server now holds only if
the cancel request does not arrive. The changed sentences carry the date.

## What was happening

`createDatabase` opened the pool only with `max`. Measured on 21-Nov-2026 against the thread's Postgres
16, with a TCP proxy on the same machine that stops passing bytes without closing anything (a silent
network failure):

1. **A query that does not respond keeps its connection.** Pool of 2: two stuck queries occupy both
   connections; at 3 s they still have neither response nor error.
2. **Asking for another connection with the pool full waits with no deadline.** At 5 s it is still
   queued (`waiting: 1`). Everything is released only when the socket is closed from outside.
3. **`pg`'s `query_timeout` does not fix this: it corrupts.** When it expires, the query fails but the
   connection is not closed and keeps the query in flight. In a drizzle-style transaction, the
   `rollback` queues behind that query and also times out, and drizzle releases the connection without
   error: it goes back to the pool with the transaction still open. When the network returns, the next
   part of the app that takes it does `begin`, its write and `commit`, and that `commit` **also commits
   the writes the first one reported as failed**: the table was left with `[1, 2, 3]` when only 3 should
   be there.
4. **A checked-out connection that drops brings down the process.** While a drizzle transaction holds
   the connection, the pool does not listen for its error event, and an error with no listener is an
   uncaught exception (`Connection terminated unexpectedly`). It already happened in main; the
   `keepAlive` of this fix, which turns a dead network into an error, would make it more frequent.

The reproduction is in the log (F1). This ADR's tests fail with main's code (13 of the 16 of
`pool.test.ts`, and the two of tasks and store) and with `pg`'s `query_timeout` (the transaction one
gives `[1, 2, 3]`).

## Decision

The deadline belongs in the pool, not in each caller. `createDatabase` builds its own pool (`TimedPool`,
`packages/db/src/pool.ts`) over `pg`'s, and the app passes it the deadlines of its configuration.

| Deadline                  | Variable (seconds)                    | Default     | Who uses it                                                                                                               | What happens when it expires                                                                                                                                                                                         |
| ------------------------- | ------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Asking for a connection   | `DATABASE_CONNECT_TIMEOUT_SECONDS`    | 10          | Everything that uses the pool: taking a free one or opening a new one                                                     | It fails with `pg-pool`'s error (`timeout exceeded when trying to connect`, or `Connection terminated due to connection timeout` on opening one). Nothing was sent to the database.                                  |
| Each statement, the short | `DATABASE_QUERY_TIMEOUT_SECONDS`      | 30          | Everything issued outside a scope: requests, the cache, the long query queue, the migrations check                        | The statement fails (`AppError` `internal`, reason `database_statement_timeout`, with `limitMs`). The connection is closed and does not go back to the pool. Anything sent through it afterwards fails the same way. |
| Each statement, the long  | `DATABASE_LONG_QUERY_TIMEOUT_SECONDS` | 900         | The materialization store (everything it asks of the app's database, whoever calls it) and the queue tasks (`runDueJobs`) | The same as the short.                                                                                                                                                                                               |
| Keepalives                | `DATABASE_KEEPALIVE_SECONDS`          | 30          | Each pool connection: how long without traffic before the first probe. The interval and retries are the system's          | When the system declares the connection dead, whatever runs on it fails and the connection does not go back to the pool.                                                                                             |
| Migrations                | (none)                                | no deadline | `runMigrations`, wherever the database comes from                                                                         | There is no statement deadline: the turn deliberately waits without one (ADR 0054, point 4) and migrations run with the database's deadlines. Acquiring the connection does have its own.                            |

The four are validated on startup: integers, from 1 to 600, 3600, 86400 and 7200. The long one cannot be
shorter than the short one (`DATABASE_LONG_QUERY_TIMEOUT_SECONDS` ≥ `DATABASE_QUERY_TIMEOUT_SECONDS`,
also against the other's default value). The total number of connections the app holds open per instance
does not change: there is no new pool (it is still twice `DATABASE_POOL_MAX`, ADR 0045). On the server
there may be more while already-cut statements keep running (from the review: see "Changes from the
review", 2). Since 2026-11-24 (ADR 0134), only if a cut statement's cancel request does not arrive: the
connection's slot comes back when the server has released it.

### A deadline of its own, which closes the connection

Each statement carries a clock of this process. When it expires, the statement fails and the connection
is abandoned: `end()` (so that `pg` does not mistake the closing for a drop), and the socket is cut
without saying goodbye, because a network that does not respond would not answer the goodbye either and,
until the close finishes, `pg-pool` does not give its slot to whoever is waiting. Whatever is sent
through that connection afterwards (drizzle's `rollback`) fails at once with the same error, without
reaching the database, and on release the pool discards it even if it is released without error.

It changed on 2026-11-24 (ADR 0134): on expiry the socket is no longer cut. First the cancel request is
delivered, over a separate socket with its own deadline; then the database's response is awaited and the
connection says goodbye with the close message. The socket is cut only if the close deadline expires.
The connection's slot stays taken until then.

**A cut transaction leaves nothing written.** Its `commit` never reaches the database, because the
connection is already closed on this side and is not used again; and the database rolls back an open
transaction when it notices the connection has closed. That is what point 3 above broke.

### The long, with a scope and not with a separate pool

A separate pool for long work cannot be guaranteed: a task's body reaches the database from inside
(`getDb()`, the cache, the query queue), and each statement would have to be checked to see which pool
it goes through. Also, one more for the store would raise connections per instance to three times
`DATABASE_POOL_MAX`.

Instead, whoever does something long says so: `withQueryDeadline("long" | "none", work)`. Everything
`work` asks of the pool, directly or across several calls and awaits, carries that deadline
(`AsyncLocalStorage`). Three places open it:

- `runDueJobs`, around each task's `run`: what the task issues carries the long deadline. Claiming the
  tasks and closing their runs stays short.
- The store, in each of its members (`onLongDeadline`), also in those of the session it opens: before
  reading it converts what remains of the previous format. A new store member not listed there does not
  compile. What the session reads goes through the read pool, which has its own deadlines.
- `runMigrations`, with `"none"`.

Three precautions the tests fix:

- **The scope is read when the connection is requested, not when it is handed over.** `pg-pool`'s
  `pool.query` passes the connection to the statement from `connect`'s callback, which may run in the
  scope of whoever released the connection being handed over. With a pool of 1, long work waiting on
  what short work releases would otherwise be cut, and vice versa.
- **`work` is awaited inside the scope.** Drizzle builds a query without running it until someone awaits
  it; awaited by the caller, it would run outside the scope. The first test run caught this.
- **There is one scope for the whole process** (on the global object, via `Symbol.for`): the app loads
  this module more than once, and a task could open the scope in a different copy from the pool's.

### The rest of the pool

- **Each connection always listens to its error notice.** This fixes point 4: the failure still reaches
  the running statement, the process keeps going, and the connection, now useless, does not go back to
  the pool.
- **Cursors and row streams** (`submit`) are rejected on a connection with a deadline: they hold the
  connection across several round trips that this deadline does not cover. Nothing in the app uses them
  on this pool.
- **Without deadlines, the pool behaves as before**, with the system's keepalives: that is how the tests
  and the console commands open it.
- `statement_timeout` is not used: it depends on the server responding, and would also cut long work.

## What it assumes, and what happens if it fails

- **That a healthy short statement takes less than its deadline.** If one takes longer, it fails with a
  visible error. If it was in a transaction, the whole transaction is rolled back. If it was standalone
  (outside a transaction), it may still be applied later: the database does not check whether the client
  is still there while the statement runs or waits for a lock, and when it finishes it commits (from the
  review, measured: "Changes from the review", 2). Slower or with an error, never half done. Since
  2026-11-24 (ADR 0134), a standalone one is applied only if the cancel request does not arrive.
- **That nothing short waits longer than its deadline for a lock within a single statement.** The code
  was reviewed on 21-Nov-2026 (`for update`, `lock table`, keyed locks and `lock_timeout` outside the
  tests). Transactions holding row locks only touch the database and are short. Anything that may take
  long is not waited on with a lock: the query queue polls with short transactions (`query-slots.ts`),
  uploads use leases with expiry, a load marks its row as "loading" and loads without a lock, and tasks,
  prewarming and sweeps use `skip locked`. The two long lock waits already have their scope: the
  migrations turn (no deadline) and the store's lock (long, with its 30 s `lock_timeout`). If a
  migration takes a strong lock on a table while another instance is serving (a rolling deployment),
  whatever waits for that table fails at 30 s with a visible error, instead of waiting indefinitely as
  before.
- **A cut during the `commit`.** The database may or may not have committed, and the caller receives the
  error without knowing which: all or nothing, never half. The same happens today if the network drops
  there.
- **The database may carry on with the cut statement**, and keep its locks, until it notices the close.
  If the network died, that depends on the server's keepalives or on the statement finishing and not
  being able to respond. Meanwhile, whatever waits for those locks hits its own deadline and fails
  visibly. The pool connection is already free. Having the database notice sooner is a proposal (see
  "What remains open" of the PR). The review measured what that costs and left it as an open serious one
  ("Changes from the review", 2). Since 2026-11-24 (ADR 0134), the database cancels the statement when
  the cancel request reaches it. If it does not arrive, the database itself releases an idle session
  (even one in a transaction, with its locks), via the idle timeout or the session's keepalives. One
  that is still running lasts until its statement finishes.
- **If the scope is lost** (something that runs outside the await chain, like a timer or a listener set
  up outside the scope), it falls to the short deadline: error and rollback, never partial data.
- **The console commands** (`migrate`, `reset-link`) open their own pool without the configuration's
  deadlines: they only read their usual variables. They have one connection, serve no requests and their
  output is seen by whoever runs them. Migrations would have no statement deadline anyway (point above).
  It remains open.
- **The interval and retries of the keepalives** are the system's; Node only sets the first probe. They
  are no use on a connection stalled by an intermediary that is still alive: the per-statement deadline
  covers that.

## Tests

`packages/db/src/pool.test.ts`, against Postgres and with the proxy in `test-proxy.ts`
(`startStallingProxy`, exported from `@mixto/db/testing`): the stuck statement that is cut, its
connection closed and the pool that serves again; what follows through that connection; the transaction
cut with the network coming back and another one that commits (only the other's persists); the
checked-out connection cut abruptly, without an uncaught exception; the full pool, through `pool.query`
and through a transaction; the database that accepts and does not answer; the keepalives; the scope; the
long and the short in a pool of 1, in both directions; migrations that wait for the turn longer than
both the pool's short and long deadlines. `jobs.test.ts`: a task with a statement longer than the short
deadline. `postgres.deadline.test.ts`: a load that waits for the store's lock longer than the short
deadline. `config.test.ts`: default values, rules and the rule between the two deadlines.
`apps/web/src/server/db.test.ts`: the app's pool (`getDb`), with the configuration built by `loadConfig`
from text variables, cuts at each of the four deadlines those variables specify.

Where a test requires something to be cut, what is cut is what the proxy stalled and never answers: it
does not depend on how fast the machine is. Where it requires something long to pass, the long deadline
is one minute and the long operation lasts a second and a half.

Mutations of the fix, one at a time and not left in the repo, and the test that fails with each: without
the error listener, that of the abrupt cut; reading the scope on delivering the connection, the two of
the pool of 1 and that of the migrations; only rejecting on expiry, without closing: the test of what
follows on that connection; the migrations without `"none"`, theirs; without the scope in the task
runner, the task one; without `onLongDeadline`, the store's; `getDb` without the configuration's
deadlines, the four of `db.test.ts`.

## For the tasks that follow

- What runs long on the app's pool goes inside `withQueryDeadline("long", …)`, unless a task or the
  store already calls it. What must wait without a deadline (only migrations, today) goes with `"none"`,
  with its reason in its ADR.
- Whoever adds a member to the store names it in `onLongDeadline`.
- Short work does not wait on a lock another may hold longer than the short deadline: it waits the way
  it does today (short polls, leases, `skip locked`), or the wait goes inside a scope, with its reason.
- A cursor on this pool needs its own deadline per read: today it is rejected.
- **Task 29 (Redis).** What ADR 0083 says applies: the Redis client needs its own per-operation
  deadline, which releases what the operation holds. The deadlines of the result cache are still those
  of the code (ADR 0083, minor 5).
- Tests that need a database that does not respond use `startStallingProxy`: `stall()` stalls what is
  open, `deliver()` delivers what was buffered, `cut()` cuts abruptly.

## Changes from the review (2026-11-21)

Fable 5.2 reviewed with high effort, from scratch, on the branch (cf8ed98), in another change. It does
not pass without serious findings: two came out, both maintenance-level (neither loses or corrupts data
or opens an access). One was fixed here and the other remains open, because fixing it changes the
central decision of this ADR.

### 1. Serious, fixed: in server mode the deadlines could not be configured

`deploy/server/compose.yaml` passes the app only the variables it names, and did not name the four new
ones. Whoever installs in server mode could write them in `.env`, as `docs/installation.md` says, and
the app silently carried on with its default values. The issue's condition requires the deadlines to
come from configuration; in server mode they did not.

**Fix:** the compose file passes all four (`${X:-}`: if empty, the app's defaults apply). Test in
`apps/web/src/deploy-config.test.ts`: every `DATABASE_*` configuration variable reaches the compose
file's `app` service. It fails without the fix (`falta DATABASE_CONNECT_TIMEOUT_SECONDS…`). The
serverless mode does not have this problem: there the platform sets all the variables.

### 2. Serious, open: cut statements keep running on the server

**Fixed on 2026-11-24** in [ADR 0134](0134-the-deadline-cut-reaches-the-server.md).
What follows is what the review measured with the code of that time.

When a deadline expires, the connection is closed on this side and its pool slot is freed. The server
does not find out while the statement runs or waits for a lock: Postgres only checks whether the client
is still there when it finishes. Measured against the thread's Postgres 16, without an intermediary (the
network is healthy; the database is the slow part):

- **More connections on the server than the pool's cap.** Pool of 2 with a deadline of 300 ms, and a
  table taken by another session (`lock table … in access exclusive mode`). Twelve standalone `insert`s,
  one after another: all twelve fail with the deadline error, the pool is left with 0 open connections,
  and the server has **12 processes** waiting for the lock. Each cut statement leaves its own process
  behind, and the pool opens another connection for the next one. With a slow database or a table locked
  for a long time (a migration in a rolling deployment, for example), an instance may reach the server's
  `max_connections`, and then no instance or command can connect. Before this fix those requests waited
  without a deadline, but the server never had more connections than the cap (ADR 0045).
- **A standalone statement that returned an error still gets written.** In that same measurement, when
  the table was released, **all 12 rows were written**, although all twelve had answered with an error.
  The same with a single one: a standalone `insert … select … from pg_sleep(1.5)` with a 300 ms deadline
  fails, and a second and a half later the row is there. Inside `db.transaction` it does not happen: the
  database finishes the statement, cannot reply and rolls back the whole transaction (measured: nothing
  is left).
- **With the network dead** (a proxy that does not pass the close on to the database): the session stays
  `idle in transaction` with its locks until the server declares it dead. Another `insert` with the same
  key waits, is cut at its deadline and, when the first session finally closes, gets written. The PR
  already left the lock issue open; the test proxy (`test-proxy.ts`) cuts its connection to the database
  as soon as the pool closes its own, so no test sees this side.

**Why it is maintenance-level and not phase-level.** Each write is either applied whole or not at all,
and it is one the app asked for; what is wrong is what the caller was told. A flow where a late write
breaks something saved was searched for, and none turned up: `materialize` (marks the load failed or
ready with the load number in the condition), the closing of runs in `runner.ts` and the states in
`query-jobs.ts` (conditioned on identifier and state; a result's file is not deleted if closing fails)
and the removal in `connections.ts` (transactions, and repeatable steps). Nor does it open any access:
whatever grants access is written inside a transaction, with its audit entry, and if cut it is rolled
back whole (members, invitations, the grants in `data-access.ts`, password change); the standalone
session writes only remove access. If a flow that breaks turns up, it becomes phase-level.

**Why it was not fixed here.** The robust solution is for the cut to reach the server, and that changes
when the connection is closed and when its slot comes back, which is the central decision of this ADR:

- The simple way, sending the cancel request alongside the close, had already been tried in this repo,
  and the review of ADR 0069 marked it serious: behind a connection intermediary the request is always
  lost, because the connection closes first. The request has to be delivered before closing.
- With a statement running, `end()` in `pg` 8.23 cuts the socket immediately, and `pg-pool` only
  discards a connection released without error if it already sees that close was requested. Delivering
  the request first forces a decision about who holds the connection in the meantime and when its slot
  comes back, and adds a deadline (for delivering the request).

**Proposal**, for an issue of its own (N4, touches `packages/db/src/pool.ts`):

1. When the deadline expires, ask the server to cancel whatever runs on that connection, with the
   protocol's cancel request over a separate socket, as the store's read pool already does
   (`reader-pool.ts`, ADR 0069, point 4): delivered before closing, with its own deadline, and without
   failing if it cannot be delivered. The caller receives the error when the deadline expires, as today.
2. Decide when the pool slot comes back: once the request is delivered (or at its deadline), as in the
   read pool, or immediately, as today. The former keeps the server within its cap; the latter does not.
3. For a dead network, where the request does not arrive: have the server release a departed client by
   itself (`idle_in_transaction_session_timeout` and `tcp_keepalives_*` in the app's session), which is
   what the PR already proposed.
4. Tests: the measurement above (twelve cuts with the table locked: the server does not exceed the cap
   and no row is left), and the case where the request does not arrive.

Meanwhile, this ADR and `docs/installation.md` say what really happens. They said that on expiry "its
transaction is undone whole" and that "the total of connections per instance does not change"; both
sentences were corrected ("Decision" and "What it assumes").

### What the review checked

- **The issue's conditions**, with the PR's tests run here: `pool.test.ts` (16),
  `jobs.test.ts` and `postgres.deadline.test.ts` (18), `config.test.ts` (44) and, in the app,
  `db.test.ts` (4) and `deploy-config.test.ts`, in green.
- **A store load cut halfway** (the PR had no test that cut the long path). With the long deadline at 3
  s and the network stalled while writing the load table, and then inside the transaction that swaps the
  table (waiting for its lock): the load fails with the deadline error, the previous table stays intact,
  no stray load table or open session is left, and the next load passes.
- **The configuration**: empty takes the default value; zero, negatives, decimals, text and values above
  the maximum are rejected, naming the variable; the long smaller than the short is rejected also
  against the other's default value. They behave the same as `DATABASE_POOL_MAX`.
- **With the machine loaded**, during the control's turn: four rounds of the PR's tests with 36 load
  processes, and three rounds of the whole suites of `@mixto/db` and `@mixto/platform` with 24 (machine
  load between 30 and 60). This PR's tests passed every time.
- **What the PR claims of its tests reproduces.** With main's pool, 13 of the 16 of `pool.test.ts`, that
  of tasks and that of the store fail. Each of the seven mutations in "Tests" makes the stated test
  fail: without the error listener, that of the abrupt cut; reading the scope on delivering the
  connection, the two of the pool of 1 and that of the migrations; only rejecting on expiry, without
  closing, breaks the test of what follows on that connection (and the transaction one); `runMigrations`
  without `"none"`, theirs; the runner without scope, the task one; `replaceTable` unwrapped, the
  store's; `getDb` without the deadlines, the four of `db.test.ts`. The review added nine more
  mutations, and seven of them make some test fail: the short deadline ignored (9 of `pool.test.ts`, 2
  of `db.test.ts`, that of tasks and that of the store), the long deadline ignored (only that of
  `db.test.ts`), `withQueryDeadline` without awaiting inside, with no deadline for acquiring a
  connection, without `end()` on expiry, without keepalives and without the rule between the two
  deadlines. The two that make none fail are minor findings 1 and 2.
- No existing test or deadline was loosened: the PR only adds tests.

### Minor ones (they go to an issue, they were not fixed here)

1. **Only `replaceTable` has a test of the long deadline in the store.** With `dropTable`,
   `dropConnection` and `openSession` not wrapped in `onLongDeadline`, it compiles and the 404 store
   tests pass. "A new one not listed does not compile" holds for a missing member, not for one listed
   without its scope.
2. **No test pins down cutting the socket by hand in `expire`.** Without
   `client.connection.stream.destroy()` all pass: with a statement running, `end()` in `pg` 8.23 already
   cuts the socket. The line guards against a change in `pg`; today it does nothing.
3. **The tests run healthy operations against a 300 ms deadline** (`pool.test.ts`: `select 1`, `begin`,
   `insert` and opening a connection; `jobs.test.ts`: taking the task and closing its run; `db.test.ts`,
   with 1 s). They did not give red with the machine loaded (above), but that is slack, not a guarantee:
   a process busy for 400 ms cuts a healthy statement that had already been answered, because when it
   comes back Node handles the timer before the network (measured). The ADR 0083 review tests avoid this
   by using the short deadline only for what never responds.
4. **The deadline counts from when the statement is requested, not from when it is sent.** Two
   concurrent statements on the same connection share the clock: two 200 ms ones with a 300 ms deadline
   inside a transaction, and the second is cut (measured). `datasets.ts` requests several at once within
   a transaction (`Promise.all` over `tx`).
5. **The scope is fixed when the connection is requested, and that applies inward too.** A connection or
   transaction requested under the short deadline stays short even if something later runs inside
   `withQueryDeadline("long", …)` (measured), and vice versa. Nobody does that today: the store requests
   its connections inside its scope. It is left as a caution for "For the tasks that follow", with no
   test pinning it down.
6. **What a long scope leaves set up stays long.** A timer set up inside a task runs with the long
   deadline (measured), and so does `replaceTable`'s row source. Today these all finish with their work;
   something that stayed alive in the process (an interval started inside a task) would run with the
   long deadline forever.
7. **`client.query({ text, callback })`**, with the callback inside the request, returns no promise and
   gets no deadline. Nothing in the app uses it; drizzle and `pool.query` go through the paths that have
   one.
8. **The console commands** (`migrate`, `reset-link`) still lack the configured deadlines, and the
   `readJournal` comment (`migrate-check.ts`) says the pool has no connect deadline. Both were already
   in "What remains open" of the PR.
9. **`apps/web/.env.example`**: the review could not read it (sessions do not read `.env` files).
   `deploy-config.test.ts` checks that it contains the four variables and that the app starts with them;
   that its values are the defaults remains unchecked.
