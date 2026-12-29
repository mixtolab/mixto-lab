# 0088. The database pool cuts what does not respond

Date: 2026-11-21. Status: accepted, reviewed (see "Changes from the review"). Fix
(level N4), which came out of the review (ADR 0083, "Changes from the review", 3). It touches two
sensitive routes, `packages/db/src/migrate.ts` and `packages/platform/src/materialization/postgres.ts`,
and the pool the whole app uses (`packages/db/src/client.ts` and `pool.ts`): it carries a review of its own.

**Note of 2026-11-24 ([ADR 0134](0134-the-deadline-cut-reaches-the-server.md)).** The
serious 2 of the review was fixed there. When a deadline expires, the caller receives their error as
before, and the connection is withdrawn: the pool asks the database to cut the statement, with the protocol's
cancel request, delivered before closing the connection, and then says goodbye. The connection's place
goes back to the pool when the server has released it, so the server does not exceed the cap. The session
of each connection carries `idle_in_transaction_session_timeout` and `tcp_keepalives_*`, for when the
request does not arrive. What this ADR says of a cut statement that keeps running on the server
holds now only if the cancel request does not arrive. The sentences that changed carry the date.

## What was happening

`createDatabase` opened the pool only with `max`. Measured on 21-Nov-2026 against the thread's
Postgres 16, with a TCP intermediary on the same machine that stops passing bytes without closing anything (a network
cut without warning):

1. **A query that does not respond keeps its connection.** Pool of 2: two stuck queries
   occupy the two connections; at 3 s they are still without response and without error.
2. **Asking for another connection with the pool full waits without a deadline.** At 5 s it is still in the line
   (`waiting: 1`). Everything is released only when the socket is closed from outside.
3. **`pg`'s `query_timeout` does not fix this: it corrupts.** When it expires, the query fails but it does not
   close the connection, which goes on with the query in flight. In a transaction like drizzle's,
   the `rollback` is left behind that query and also expires, and drizzle releases the connection without
   error: it goes back to the pool with the transaction open. With the network back, the next part of
   the app that takes it does `begin`, its write and `commit`, and that `commit` commits **also the
   writes the first one gave as failed**: the table was left with `[1, 2, 3]` when only 3
   should be there.
4. **A lent connection that is cut brings down the process.** While a drizzle transaction
   has the connection, the pool does not listen to its error notice, and a notice with nobody to receive it is
   an uncaught exception (`Connection terminated unexpectedly`). It already happened in main; the
   `keepAlive` of this fix, which turns a dead network into an error, would make it more frequent.

The reproduction is in the log (F1). This ADR's tests fail with main's code
(13 of the 16 of `pool.test.ts`, and the two of tasks and store) and with `pg`'s `query_timeout`
(the transaction one gives `[1, 2, 3]`).

## Decision

The deadline goes in the pool, not in each caller. `createDatabase` builds its own pool (`TimedPool`,
`packages/db/src/pool.ts`) over `pg`'s, and the app passes it the deadlines of its configuration.

| Deadline                  | Variable (seconds)                    | Default     | Who uses it                                                                                                               | What happens when it expires                                                                                                                                                                         |
| ------------------------- | ------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Asking for a connection   | `DATABASE_CONNECT_TIMEOUT_SECONDS`    | 10          | Everything that uses the pool: taking a free one or opening a new one                                                     | It fails with `pg-pool`'s error (`timeout exceeded when trying to connect`, or `Connection terminated due to connection timeout` on opening one). Nothing was asked of the database.                 |
| Each statement, the short | `DATABASE_QUERY_TIMEOUT_SECONDS`      | 30          | Everything asked outside a scope: requests, the cache, the long query queue, the migrations check                         | The statement fails (`AppError` `internal`, reason `database_statement_timeout`, with `limitMs`). The connection is closed and does not go back to the pool. What follows through it fails the same. |
| Each statement, the long  | `DATABASE_LONG_QUERY_TIMEOUT_SECONDS` | 900         | The materialization store (everything it asks of the app's database, whoever calls it) and the queue tasks (`runDueJobs`) | The same as the short.                                                                                                                                                                               |
| Keepalives                | `DATABASE_KEEPALIVE_SECONDS`          | 30          | Each pool connection: how long without traffic before the first notice. The interval and the retries are the system's     | When the system gives the connection for dead, what runs through it fails and the connection does not go back to the pool.                                                                           |
| Migrations                | (none)                                | no deadline | `runMigrations`, wherever the database comes from                                                                         | There is no statement deadline: the turn waits without a deadline on purpose (ADR 0054, point 4) and migrations run with the database's deadlines. Asking for the connection does have its own.      |

The four are validated on startup: integers, from 1 to 600, 3600, 86400 and 7200. The long one cannot have
a shorter deadline than the short one (`DATABASE_LONG_QUERY_TIMEOUT_SECONDS` ≥ `DATABASE_QUERY_TIMEOUT_SECONDS`,
also against the other's default value). The total of connections the app has open per
instance does not change: there is no new pool (they are still twice `DATABASE_POOL_MAX`, ADR 0045). On
the server there may be more while already cut statements keep running (from the review: see
"Changes from the review", 2). Since 2026-11-24 (ADR 0134), only if the cancel request of a
cut statement does not arrive: the connection's place comes back when the server has released it.

### A deadline of its own, which closes the connection

Each statement carries a clock of this process. When it expires, the statement fails, and the connection is given
up: `end()` (so that `pg` does not take the closing for a drop) and the socket is cut without
saying goodbye, because a network that does not respond would not respond to the goodbye either and, while it does not finish
closing, `pg-pool` does not pass its place to whoever waits. What is asked afterwards through that connection
(drizzle's `rollback`) fails at once with the same error, without reaching the database, and on releasing it the
pool discards it even if it is released without error.

It changed on 2026-11-24 (ADR 0134): on expiry the socket is no longer cut. First the cancel
request is delivered, through a separate socket and with its deadline; then the database's response is awaited and it says goodbye
with the closing notice. The socket is cut only if the deadline of that closing expires. The connection's
place stays taken until then.

**A cut transaction leaves nothing written.** Its `commit` never reaches the database, because the
connection is already closed on this side and is not used again; and the database undoes an open
transaction when it notices its connection closed. It is what point 3 above broke.

### The long, with a scope and not with a separate pool

A separate pool for the long cannot be guaranteed: the body of a task reaches the database from
inside (`getDb()`, the cache, the query queue), and each statement would have to be reviewed to see
through which pool it goes. Besides, one more for the store would raise connections per instance to three times
`DATABASE_POOL_MAX`.

Instead, whoever does something long says so: `withQueryDeadline("long" | "none", work)`. Everything
`work` asks of the pool, directly or through several calls and waits, carries that deadline
(`AsyncLocalStorage`). Three places open it:

- `runDueJobs`, around each task's `run`: what the task asks carries the long deadline. Taking
  the tasks and closing their runs is still short.
- The store, in each of its members (`onLongDeadline`), also in those of the session it opens:
  before reading it converts what remains of the previous format. A new one of the store not named
  there does not compile. What the session reads goes through the read pool, which has its own deadlines.
- `runMigrations`, with `"none"`.

Three precautions the tests fix:

- **The scope is read on asking for the connection, not on delivering it.** `pg-pool`'s `pool.query` passes the
  connection to the statement from `connect`'s callback, which may run in the scope of
  whoever released the connection being delivered. With a pool of 1, the long that waits for what the
  short releases is not cut, and the other way round it is.
- **`work` is awaited inside the scope.** Drizzle builds a query without running it until someone
  awaits it; awaited by the caller, it would run outside the scope. The first run of
  the tests found it.
- **The scope is one for the whole process** (in the global object, with `Symbol.for`): the app runs
  this module more than once, and a task could open it in another copy than the pool's.

### The rest of the pool

- **Each connection always listens to its error notice.** It fixes point 4: the failure still reaches the
  statement in course, the process goes on, and the connection, which no longer serves, does not go back to the pool.
- **Cursors and row streams** (`submit`) are rejected on a connection with a deadline: they carry the connection
  across several round trips that this deadline does not cover. Nothing in the app uses them on this pool.
- **Without deadlines, the pool is the previous one**, with the system's keepalives: that is how the tests
  and the console commands open it.
- `statement_timeout` is not used: it depends on the server responding, and would also cut the long.

## What it assumes, and what happens if it fails

- **That a healthy short statement takes less than its deadline.** If one takes longer, it fails with a
  visible error. If it was in a transaction, the whole transaction is undone. If it was loose
  (outside a transaction), it may be applied anyway, later: the database does not look whether the client
  is still there while the statement runs or waits for a lock, and on finishing it commits it (from the
  review, measured: "Changes from the review", 2). Slower or with error, never half done. Since
  2026-11-24 (ADR 0134), a loose one stays applied only if the cancel request does not arrive.
- **That nothing short waits for a lock longer than its deadline within a single statement.** The
  code was reviewed on 21-Nov-2026 (`for update`, `lock table`, keyed locks and `lock_timeout`
  outside the tests). Transactions with taken rows only touch the database and are short. What
  may take long is not waited for with a lock: the query queue polls with short
  transactions (`query-slots.ts`), uploads use loans with expiry, a load marks its row
  as "loading" and loads without a lock, and tasks, prewarming and sweeps use
  `skip locked`. The two lock waits that are long already have their scope: the migrations
  turn (without a deadline) and the store's lock (the long, with its `lock_timeout` of 30 s).
  If a migration takes a table with a strong lock while another instance is serving (a
  one-at-a-time deployment), what waits for that table fails at 30 s with a visible error, instead
  of waiting without a deadline as before.
- **A cut during the `commit`.** The database could have committed or not, and the caller receives the error without
  knowing which: all or nothing, never half. It is the same that happens today if the network is cut there.
- **The database may go on with the cut statement**, and with its locks, until it notices the closing.
  If the network died, that depends on the server's keepalives or on the statement finishing and
  not being able to respond. Meanwhile, what waits for those locks hits its own deadline and fails
  in view. The pool's connection is already free. Having the database notice it sooner is a proposal (see
  "What remains open" of the PR). The review measured what that costs and left it as an open serious one
  ("Changes from the review", 2). Since 2026-11-24 (ADR 0134), the database cuts the statement when
  the cancel request reaches it. If it does not arrive, an idle session (also in a transaction, with its
  locks) is released by the database itself, by the idle timeout or the session's keepalives. One that
  keeps running lasts until its statement finishes.
- **If the scope is lost** (something that runs outside the chain of waits, like a timer or a
  notice set up outside the scope), it falls to the short deadline: error and rollback, never half data.
- **The console commands** (`migrate`, `reset-link`) open their own pool without the configuration's
  deadlines: they only read their usual variables. They have one connection, serve no requests and
  whoever runs them sees them. Migrations would have no statement deadline anyway (point above).
  It remains open.
- **The interval and retries of the keepalives** are the system's; Node only fixes the
  first notice. On a connection stuck by an intermediary that is still alive they are no use: each statement's
  deadline covers it.

## Tests

`packages/db/src/pool.test.ts`, against Postgres and with the intermediary of `test-proxy.ts`
(`startStallingProxy`, exported in `@mixto/db/testing`): the stuck statement that is cut, its
connection closed and the pool that serves again; what follows through that connection; the transaction
cut with the network coming back and another one that commits (only the other's stays); the lent connection
that is cut abruptly, without an uncaught exception; the full pool, through `pool.query` and through a
transaction; the database that accepts and does not answer; the keepalives; the scope; the long and the short
in a pool of 1, in both directions; the migrations that wait for the turn longer than the short deadline and
the pool's long one. `jobs.test.ts`: a task with a statement longer than the short deadline.
`postgres.deadline.test.ts`: a load that waits for the store's lock longer than the short deadline.
`config.test.ts`: default values, rules and the rule between the two deadlines.
`apps/web/src/server/db.test.ts`: the app's pool (`getDb`), with the configuration built by
`loadConfig` from text variables, cuts with each of the four deadlines those
variables say.

Where a test asks that something be cut, what is cut is what the intermediary stuck and never
answers: it does not depend on how fast the machine is. Where it asks that something long pass, the
long deadline is one minute and the long thing lasts a second and a half.

Changes to the fix, one at a time and without leaving them in the repo, and the test that fails with each: without the
error listener, that of the abrupt cut; reading the scope on delivering the connection, the two of the pool
of 1 and that of the migrations; on expiry only rejecting, without closing, that of what follows through that
connection; the migrations without `"none"`, theirs; without the scope in the task runner, the task
one; without `onLongDeadline`, the store's; `getDb` without the configuration's deadlines, the
four of `db.test.ts`.

## For the tasks that follow

- What runs long on the app's pool goes inside `withQueryDeadline("long", …)`, unless a task or the store already
  calls it. What must wait without a deadline (only migrations, today) goes with
  `"none"`, and its reason in its ADR.
- Whoever adds a member to the store names it in `onLongDeadline`.
- The short does not wait for a lock another may hold longer than the short deadline: it is waited for as today
  (short polls, loans, `skip locked`), or the wait goes inside a scope with its reason.
- A cursor on this pool needs its own deadline per read: today it is rejected.
- **Task 29 (Redis).** The same as ADR 0083 holds: the Redis client needs its own deadline
  per operation, which closes what the operation has taken. The deadlines of the result cache
  are still those of the code (ADR 0083, minor 5).
- Tests that need a database that does not respond use `startStallingProxy`: `stall()` sticks what is
  open, `deliver()` delivers what was saved, `cut()` cuts abruptly.

## Changes from the review (2026-11-21)

Fable 5.2 reviewed with high effort, from scratch, on the branch (cf8ed98), in another change. It does not pass without
serious ones: two came out, both of maintenance (neither loses or corrupts data or opens an
access). One was fixed here and the other remains open, because fixing it changes the central
decision of this ADR.

### 1. Serious, fixed: in server mode the deadlines could not be configured

`deploy/server/compose.yaml` gives the app only the variables it names, and did not name the four
new ones. Whoever installs in server mode could write them in `.env`, as
`docs/installation.md` says, and the app went on with its default values, without warning. The issue's
condition asks that the deadlines come from the configuration; in server mode they did not.

**Fix:** the compose passes the four (`${X:-}`: empty, the app's hold). Test in
`apps/web/src/deploy-config.test.ts`: every `DATABASE_*` variable of the configuration reaches the
compose's `app` service. It fails without the fix (`falta DATABASE_CONNECT_TIMEOUT_SECONDS…`). The
serverless mode does not have this problem: there the variables are set by the platform, all of them.

### 2. Serious, open: what is cut keeps running on the server

**Fixed on 2026-11-24** in [ADR 0134](0134-the-deadline-cut-reaches-the-server.md).
What follows is what the review measured with the code of that time.

When a deadline expires, the connection is closed on this side and its place in the pool is left free. The
server does not find out while the statement runs or waits for a lock: Postgres only looks whether the
client is still there on finishing. Measured against the thread's Postgres 16, without an intermediary (the network
is healthy; the database is what is slow):

- **More connections on the server than the pool's cap.** Pool of 2 with a deadline of 300 ms, and a
  table taken by another session (`lock table … in access exclusive mode`). Twelve loose `insert`s,
  one after another: all twelve fail with the deadline's error, the pool is left with 0 open connections, and
  on the server there are **12 processes** waiting for the lock. Each cut statement leaves its own, and
  the pool opens another connection for the next one. With a slow database or a table taken for a long while
  (a migration in a one-instance-at-a-time deployment, for example), an instance may reach the
  server's `max_connections`, and then all instances and commands stop getting in. Before
  this fix those requests waited without a deadline, but the server never had more connections
  than the cap (ADR 0045).
- **A loose statement that gave an error stays written.** In that same measurement, on releasing the
  table, the **12 rows were written**, when all twelve had answered with an error. The same
  with a single one: a loose `insert … select … from pg_sleep(1.5)` with a deadline of 300 ms fails, and a
  second and a half later the row is there. Inside `db.transaction` it does not happen: the database finishes the
  statement, cannot respond and undoes the whole transaction (measured: nothing is left).
- **With the network dead** (an intermediary that does not pass the closing on to the database): the session stays
  `idle in transaction` with its locks until the server gives it for dead. Another `insert` with
  the same key waits, is cut at its deadline and, when the first session finally closes, stays
  written. The PR already left the lock matter open; the tests' intermediary
  (`test-proxy.ts`) cuts the connection to the database as soon as the pool closes its own, so no
  test sees this side.

**Why it is of maintenance and not of the phase.** Each write stays whole or does not stay, and it is one
the app asked for; what fails is what the caller was told. A flow where a late
write breaks something saved was looked for, and none appeared: `materialize` (marks the load failed or ready
with the load number in the condition), the closing of runs in `runner.ts` and the states of
`query-jobs.ts` (condition by identifier and state; a result's file is not deleted on
failing the closing) and the removal in `connections.ts` (transactions, and steps that can be repeated).
Nor does it open an access: what gives access is written inside a transaction, with its audit, and
cut it is undone whole (members, invitations, the grants of `data-access.ts`, the
password change); the loose session writes only remove them. If a flow that
breaks appears, it becomes of the phase.

**Why it was not fixed here.** The robust way is that the cut reach the server, and that changes when
the connection is closed and when its place comes back, which is the central decision of this ADR:

- The simple way, asking for the cut alongside the closing, was already tried in this repo and the review of
  ADR 0069 marked it serious: behind a connection intermediary the request is always lost,
  because the connection closes first. The request has to be delivered before closing.
- With a statement in course, `end()` of `pg` 8.23 cuts the socket instantly, and `pg-pool` only
  discards a connection released without error if it already sees that closing requested. Delivering the request first
  forces one to decide who holds the connection meanwhile and when its place comes back, and adds a
  deadline (that of delivering the request).

**Proposal**, for an issue of its own (N4, touches `packages/db/src/pool.ts`):

1. When the deadline expires, ask the server to cut what runs on that connection, with the protocol's
   cancel request and through a separate socket, as the store's read pool already does
   (`reader-pool.ts`, ADR 0069, point 4): delivered before closing, with its own deadline, and without
   failing if it cannot be delivered. The caller receives their error when the deadline expires, as today.
2. Decide when the pool's place comes back: on delivering the request (or at its deadline), as in the read
   pool, or instantly, as today. The former keeps the server's cap; the latter does not.
3. For the dead network, where the request does not arrive: that the server release by itself the client that left
   (`idle_in_transaction_session_timeout` and `tcp_keepalives_*` in the app's session), which is
   what the PR already proposed.
4. Tests: the measurement above (twelve cuts with the table taken: the server does not exceed the cap and
   no row is left), and that of the request that does not arrive.

Meanwhile, this ADR and `docs/installation.md` say what really happens. They said that on expiry
"its transaction is undone whole" and that "the total of connections per instance does not change"; the two
sentences were corrected ("Decision" and "What it assumes").

### What the review checked

- **The issue's conditions**, with the PR's tests run here: `pool.test.ts` (16),
  `jobs.test.ts` and `postgres.deadline.test.ts` (18), `config.test.ts` (44) and, in the app,
  `db.test.ts` (4) and `deploy-config.test.ts`, in green.
- **A store load cut halfway** (the PR had no test that cut the long path).
  With the long deadline at 3 s and the network stuck while writing the load table, and then inside the
  transaction that changes the table (waiting for its lock): the load fails with the deadline's error, the
  previous table stays whole, no loose load table or open session is left, and the following
  load passes.
- **The configuration**: empty takes the default value; zero, negatives, decimals, text and
  values over the cap are rejected naming the variable; the long smaller than the short is rejected
  also against the other's default value. They behave the same as `DATABASE_POOL_MAX`.
- **With the machine loaded**, inside the turn of the control: four rounds of the PR's tests with
  36 load processes, and three rounds of the whole suites of `@mixto/db` and `@mixto/platform` with
  24 (machine load between 30 and 60). This PR's tests passed every time.
- **What the PR claims of its tests reproduces.** With main's pool, 13 of the 16 of
  `pool.test.ts`, that of tasks and that of the store fail. The seven changes of "Tests" make fail what
  it says: without the error listener, that of the abrupt cut; reading the scope on delivering the connection,
  the two of the pool of 1 and that of the migrations; on expiry only rejecting, without closing, that of what
  follows through that connection (and that of the transaction); `runMigrations` without `"none"`, theirs; the
  runner without scope, the task one; `replaceTable` unwrapped, the store's; `getDb` without the
  deadlines, the four of `db.test.ts`. The review added nine more changes, and some test fails with
  seven: the short deadline ignored (9 of `pool.test.ts`, 2 of `db.test.ts`, that of tasks and that of the
  store), the long deadline ignored (only that of `db.test.ts`), `withQueryDeadline` without awaiting
  inside, without a deadline to ask for a connection, without `end()` on expiry, without keepalives and without the rule
  between the two deadlines. The two that make none fail are minor ones 1 and 2.
- No test or deadline that already existed was loosened: the PR only adds tests.

### Minor ones (they go to an issue, they were not fixed here)

1. **Only `replaceTable` has a test of the long deadline in the store.** With `dropTable`,
   `dropConnection` and `openSession` not wrapped in `onLongDeadline`, it compiles and the 404 store
   tests pass. "A new one not named does not compile" holds for a missing member, not for
   one named without its scope.
2. **No test fixes cutting the socket by hand in `expire`.** Without
   `client.connection.stream.destroy()` all pass: with a statement in course, `end()` of
   `pg` 8.23 already cuts the socket. The line protects from a change of `pg`; today it does nothing.
3. **The tests put the healthy to run against a deadline of 300 ms** (`pool.test.ts`: `select 1`,
   `begin`, `insert` and opening a connection; `jobs.test.ts`: taking the task and closing its run;
   `db.test.ts`, with 1 s). They did not give red with the machine loaded (above), but it is slack, not
   a guarantee: a process busy 400 ms cuts a healthy statement that had already answered,
   because on coming back Node serves the timer first and the network afterwards (measured). The tests of the
   review of ADR 0083 avoid it by leaving the short deadline only for what does not respond.
4. **The deadline counts from when the statement is asked, not from when it leaves.** Two statements at once
   through the same connection share the clock: two of 200 ms with a deadline of 300 ms inside a
   transaction, and the second is cut (measured). `datasets.ts` asks for several at once through a
   transaction (`Promise.all` over `tx`).
5. **The scope holds on asking for the connection, also inwards.** A connection or a transaction
   asked in the short stays short even if afterwards something runs inside
   `withQueryDeadline("long", …)` (measured), and the other way round. Today nobody does it: the store asks for its
   connections inside its scope. It is left as a precaution for "For the tasks that follow", without a
   test that fixes it.
6. **What a long scope leaves set up stays long.** A timer set up inside a task runs
   with the long deadline (measured), and `replaceTable`'s row source too. Today they are things that
   finish with their work; something that stayed alive in the process (an interval that starts inside
   a task) would run long forever.
7. **`client.query({ text, callback })`**, with the callback inside the request, returns no
   promise and is left without a deadline. Nothing in the app uses it; drizzle and `pool.query` go through the paths
   with a deadline.
8. **The console commands** (`migrate`, `reset-link`) still lack the configuration's deadlines,
   and the comment of `readJournal` (`migrate-check.ts`) says the pool has no deadline to
   connect. Both were already in "What remains open" of the PR.
9. **`apps/web/.env.example`**: the review could not read it (sessions do not read `.env` files).
   `deploy-config.test.ts` checks that it brings the four variables and that with them the app starts;
   that its values are the default ones remains unchecked.
