# 0069. Removal with its row, the idle deadline and canceling on the server

Phase and task: F1

Date: 2026-11-20. Status: accepted, reviewed (see "Changes from the review" and, for point 5,
"Changes from the review"). Fix of another pending item (N4) and another change (N3), in
a single PR because they touch the same store session. It changes the store contract of task 16
([ADR 0033](0033-materialization-store.md) and [0064](0064-files-each-connection-has-its-own-tables.md)):
`dropTable` receives what the account does with the removal. It touches a sensitive route
(`packages/platform/src/materialization/`). Anything marked as a proposal was not requested.

What was asked, in four points:

1. **Removal and load at once.** The row and the table are always left in agreement, without the row
   being held while talking with the store.
2. **The old load that is still alive.** A reload given up as abandoned that is in truth still alive does not
   leave in the store a table without its row. Without depending on how long anything takes.
3. **The idle deadline.** A query that sets `idle_in_transaction_session_timeout` to 0 does not turn off
   the deadline the session promises.
4. **Canceling cuts on the server.** With the cap at 2, canceling several long reads
   leaves, after a while, no more read connections than the cap. Without the tests'
   `pg_terminate_backend`.

## Decision

### 1. The table and the row go together

**What was happening.** `removeMaterialization` read the row, removed the table and then, in another
transaction, deleted the row if it still named the load read. If between the read and the removal a
reload put its table, the removal took it away and the reload left the row ready: row without a table.
The window grew with a long read, because removing the table waits for it up to 30 seconds.

**What was done.** Removing the table and removing the row are now a single transaction of the store, with
the connection's lock (`connection/<id>`). It is the same lock with which `replaceTable` checks
that the row still names its load before putting its table.

- `dropTable(owner, table, { account })`. Inside its transaction, the store:
  1. removes the copy of the previous schema, if there is one, and the table. Here it waits for whoever reads it;
  2. runs the account's step with that same transaction (`account(tx)`);
  3. commits.

  If the step fails, everything is undone: the table comes back and the error comes out as is, without going through the
  store's errors.
- The account's step (`service.ts`) deletes the row only if it still names the load that was read,
  the same connection and the same name, and notes `materialization.deleted` with the deleted row. If
  it deletes none, it is `conflict` (`loading`): a load took the name and it rules.
- If the store returns without having run the step, `removeMaterialization` answers `internal`: a
  store that removes the table without the row is a failure, and it is said (proposal).

**The row is not left held while talking with the store.** The long wait (a read that
has the table) is before the account's step, with the row free. A load may take it in that
while, and then the step does not find the row and everything is undone. The row is held only from
the `delete` until the commit, and in that stretch the row and the audit are written, without waiting
for anyone of the store. What takes it from the other side are short account transactions (taking the
name, closing a load), which wait for nothing of the store: they cannot wait in a circle.

**What is covered:**

- a whole load between the read and the removal: `conflict`, and its table and its row stay;
- a load that took the name and did not finish: `conflict`, and what was loaded before is still read
  until the load puts its own;
- the old load that is still alive (point 2).

**Discarded:**

- **That `dropTable` require the load number** (the proposal of ADR 0064). Alone, it is not
  enough. After a failed load, the row carries the number of the failed one and the table that of the
  previous good one, so removal would need another rule to remove it. And the case of the old load
  stays open: the row and the table still go in two steps.
- **Claiming the row as if it were a load** (setting it `loading` with a removal number and then
  removing). If something is cut off in between, the row is left "loading" for an hour. Besides, the conversion of the
  previous format looks at those rows.
- **Taking the row (`for update`) during `dropTable`.** It is what the issue and ADR 0056 do not
  allow: the row would be held while waiting for whoever reads.

### 2. The old load that is still alive

With point 1, a removal and a load, however old, can only happen in two
orders, because both go with the connection's lock:

- **the load puts its table first.** If the row still names it, the removal takes the table and the
  row together, and the load, on closing, does not find its row (`conflict`). If the row names another
  load, the removal is undone;
- **the removal goes first.** The load gets to put its table, checks the row with the lock taken, does
  not find it and puts nothing.

There is no deadline in between: how long each takes does not matter.

**Every store transaction goes in `read committed`**, whatever the database or the role says
(`begin isolation level read committed`). It was not asked for (proposal), but without this point 2
depends on how the database is configured. What is checked with the lock taken (whether the row still
names the load, whether the connection was deleted) has to see what was committed by whoever had the
lock before. In `repeatable read`, the snapshot is taken with the first statement, which is the one that
asks for the lock, before waiting. If whoever operates leaves the database or the role in
`repeatable read` (`default_transaction_isolation`), the old load would see the row the removal already
removed and would leave its table without a row. With the database in `repeatable read` and without this
change, the test fails so ("a table without its row"). It holds for all the store's transactions
(`inTransaction` and `prepare`, which checks `isGone` likewise). With the database as it comes, it was
already `read committed`: nothing changes for it.

### 3. The idle deadline

The session set the idle deadline before each batch, and the database starts counting it when the batch
ends and the transaction is left waiting. A query that set it to 0 while delivering rows left the
transaction open with no deadline.

Now each batch's request is: set the two deadlines, `fetch`, and set the idle deadline again. It all
goes in one request. Between the batch and the deadline that follows it, the transaction is never left
waiting without it. The query runs only inside the `fetch`, so nothing of its runs afterwards. Only
numbers and the cursor's fixed name go in the request, nothing from the query. The `fetch` result is
taken from the response (`fetchedOf`), not the last one.

**A failing batch is rolled back right away** (what ADR 0059, point 6, left for another change; the
issue did not ask for it, so it is a proposal). If the batch fails, what follows in the request does not
run: the transaction is left aborted, the database releases its tables and the `set local`s revert,
including the idle deadline, which goes back to the database's (none, if the database does not set one).
Previously, a failing first batch was rolled back right away, but a failure in a later one waited for
the reader to close the cursor, and if they did not close it the transaction was left open without a
deadline. Now every failing batch rolls back the transaction before returning the error.

### 4. Canceling cuts on the server

**Of the issue's two options, the first: cutting off what is running**, which is what
`pg_cancel_backend` does. **Proposal: not by `pg_cancel_backend`, but by the Postgres protocol's cancel
request**, the same one any Postgres client sends when canceling. Both end up doing the same on the
server (the database interrupts that process's statement); only the path differs. Why the path, below.
On releasing a connection with an error (a canceled read, a lost connection), the store's pool
(`reader-pool.ts`):

- sends through a separate socket a 16-byte packet: the length, the cancel request code, and the
  process number and the key the server gave that connection on opening it;
- keeps the connection's slot until it finishes closing (`closeKeepingSlot`), as it already
  did with all other closes (ADR 0045), instead of releasing it before closing (proposal).
- waits at most 5 seconds to deliver the request (`cancelTimeoutMs`, proposal), and only once the
  request is delivered closes the connection (from the review; the PR closed it at the same time).

The request goes only to a connection that is being discarded: if it arrives late, it does not cut off
anyone else's query.

**The server-side cap holds after a short delay, not at every instant.** With a query in progress, the
`pg` library does not send the close notice: it cuts the socket (`client.end()` does so to avoid
hanging), so the slot comes back as soon as the cancel request is delivered. The server process exits
when it handles the cancel. During that window, which is milliseconds, the server may have one read
connection more than the cap for each connection being cut. Measured in the test, with samples every 2
ms during the six cancellations: there was never more than one read connection at a time, because the
new connection takes longer to get in than the old one to leave. Waiting for the server to answer the
cancel before releasing the slot remains open (see "Changes from the review": it can be done without
private parts of `pg`).

**Why not `pg_cancel_backend`:**

- it requires one more session, with its password login. With the cap full, or the server full, there
  may be no room, and that is exactly when canceling is most needed;
- it needs the server process number. Behind a connection intermediary in transaction mode, that number
  belongs to one of the intermediary's connections, which may already be serving someone else: someone
  else's query would be cut off;
- the protocol's request opens no session and takes no slot, the server handles it even when full, and
  an intermediary that handles it (the common case) forwards it to the right connection.

**Why not `client_connection_check_interval`:**

- any user can change it (`context = user`, checked in Postgres 16.16): the query can turn it off with
  `set_config`, just like the idle deadline, and it would have to be set again on each batch;
- behind an intermediary, what goes away is the intermediary's client. The intermediary's connection to
  the server carries on, and the server notices nothing;
- it depends on how often it is checked: it is one more deadline.

**The cost.** Little. With a query in progress, the slot comes back when the cancel request is delivered
(milliseconds) and, if it cannot be delivered, when its deadline expires (`cancelTimeoutMs`). Without a
query in progress (a connection that was lost, for example), whoever waits for a slot also waits for the
normal close, which has its 2 s deadline. ADR 0045 released the slot before closing because waiting for
that close held others back without shortening what kept running. Now what shortens what keeps running
is the cancel.

### 5. The account's step on loading (2026-11-22)

Anything marked as a proposal was not requested.

**What was happening.** `materialize` changed the table in the store (`replaceTable`) and, in another
transaction, left the row `ready` with its columns, its count, its time and its origin
(`resource_load`). If the process died between the two, the table was new while the row described the
previous one (or, on a first load, there was a queryable table whose row was not `ready`, and a new load
with that name took it without warning). The row stayed `loading` until the one-hour takeover, and the
next refresh read again with the previous options: the requested change was silently reverted. The
review of task 28 showed it (ADR 0091).

**What was done.** The same step removal already had: `ReplaceTableRequest.account` is what the account
does with the load. It receives the transaction of the change and what was loaded (`rowCount` and the
saved columns), and `replaceTable` runs it **at the end of the transaction that changes the table**,
with the same locks (the connection and the table), after `drop`, `rename`, `grant` and the load number.
`materialize` passes it the `update` to `ready` and the audit record. Either both are committed or
neither:

- if the process dies at any point, either the previous load is left whole, with its row (its columns,
  its count, its time and its origin), or the new one is. Never one's table with the other's row;
- if the step fails (the row no longer names this load, a document that could not be saved, the
  account's database), the previous table stays and the error comes out as is (it does not go through
  `toStoreError`, as in removal). The row is left `failed` with the error and the previous data, unless
  it already belongs to another load: that one is not touched (from the review);
- on a first load that never commits there is no table, and the row does not claim a finished load: the
  `table_exists` warning always sees what exists. There is a table in the bookkeeping if and only if
  there is a ready row;
- it goes at the end of the transaction, where it waits for anyone reading the table: the row is not
  held meanwhile (as in point 1);
- it does not change `begin`, `lock_timeout` or the store's long deadlines (ADR 0088): the transaction
  is the same, with one more statement.

**Proposal: if the store commits and the response is lost** (the connection drops during commit),
`replaceTable` rejects with the change already committed, and the row is already `ready` with the new
table. `materialize`'s `catch` moves to `failed` only a row that is still `loading` with the number of
this load; if it is already `ready` with that number, the load finished and that row is returned.
Previously it would have marked `failed` a row that describes the new table.

**What is assumed and what happens if that fails.**

- That the Postgres store lives in the same database as the account (the same as removal). If not, the
  step does not find `materialization` and fails: the previous table stays, the load fails and nothing
  can be loaded until it is fixed. Nothing is lost.
- That the process dies **before** changing the table (reading, building the waiting table): the row
  stays `loading` until the one-hour takeover, with the previous load intact. Nothing changed, it is
  consistent with point 1 and nothing is lost.
- A store that changes the table without running the step is a store failure: `materialize` says
  `internal`, like `removeMaterialization`.

**It is tested** in `service.test.ts` ("la fila de una carga y su tabla se confirman juntas", plus the
issue's reproduction without `skip`) and in the conformance suite (`materialization-conformance.ts`,
which every implementation passes). With the previous code the reproduction fails, four of the five new
tests of `service.test.ts` and the case of the conformance suite. The fifth ("si otra carga tomó el
nombre mientras esta corría…") still passes: the check the store already did stops it, not the new step
(corrected in the review; it previously said they all failed). Those the review added are in "Changes
from the review".

## What is assumed and what happens if that fails

- **The Postgres store lives in the same database as the account** (ADR 0033; `factory.ts` gives it the
  app's pool). If it were built with another database, the account's step does not find
  `materialization`, fails and the whole removal is rolled back: the table and the row stay. Nothing is
  lost; the removal cannot be done until it is fixed.
- **`replaceTable` checks the row with the connection's lock taken before putting its table** (it
  already was). It is what prevents a load from putting its table after the removal. The old-load test
  covers it.
- **The process may crash at any moment of the removal.** The transaction is rolled back: the table and
  the row stay as they were. If it crashes with the commit in flight, either both are gone or both
  remain.
- **The server, or the intermediary, handles the cancel request.** If it cannot be delivered (the
  connection fails or its deadline expires), it is logged (`materialization.reader_cancel_failed`). If
  it is delivered and something drops it (an intermediary that does not forward it), nobody notices. In
  both cases the slot still comes back, and what was running ends at its deadline, as before the fix:
  during that window the server has one read connection above the cap for each lost request (with cap 2
  and six requests lost in a row, the review counted six). It is a read in a read-only transaction:
  there is no data to lose. "si el pedido de corte no llega…" tests it.
- **Whoever receives the cancel request closes that socket only after handling it** (from the review).
  Both Postgres (16.16) and PgBouncer (1.26.1) do, the latter closing it once it has passed it on to the
  database: that is what was measured. The pool closes the connection when it sees that close. If an
  intermediary closed that socket before forwarding the request, the connection would close first and
  the request could be lost: the above applies, and what was running ends at its deadline. Nothing is
  lost.
- **The `pg` library keeps the process number and the key in `processID` and `secretKey`.** `@types/pg`
  does not declare them: they are read with `Reflect.get` and checked. If a version renames them,
  nothing is sent and the previous point applies. The test catches it: it counts six connections again
  with cap 2.
- **The cancel request is sent unencrypted**, like that of Postgres clients up to version 16, even if
  the read connection is encrypted (the address comes from `DATABASE_URL`, which may ask for `sslmode`).
  It carries the process number and the key of a connection already being discarded, nothing from the
  query or the role's password: whoever sees it on the network can only cancel on that connection.
  Postgres handles it anyway (it does not go through `pg_hba`). An intermediary that requires encryption
  of its clients may reject it: then the previous point applies.

## How it is tested

Against the test Postgres (16.16). Each new test of a fix was run against the previous code and failed.
The one for the cancel request that never arrives guards what happens if the fix is not enough. (The
review ran it with the previous pool: there it fails, because it requires that the request was sent.)

- `packages/platform/src/materialization/service.test.ts`, "la baja y una carga a la vez", with a store
  that runs something right before or right after its `dropTable`. Each one checks that the row and the
  table agree, including the load number recorded on the table:
  - a whole load between the read and the removal: `conflict`, the new one is still read and nothing is
    recorded as removed;
  - a load that takes the name before the removal: `conflict`, the previous one is still read until the
    load puts its own in place;
  - a load from 61 minutes ago that is still alive and finishes after the removal: neither row nor
    table is left, and the load gives `conflict`;
  - the same, with the database in `repeatable read` and the load waiting for the connection's lock
    while the removal runs the account's step. It fails if only the `read committed` is removed.
- `packages/platform/src/testing/materialization-conformance.ts` (every implementation): if the
  account's step fails, the table stays and its error comes out as is; if it succeeds, it ran once, with
  a live transaction, and the table is no longer there.
- `packages/platform/src/materialization/postgres.test.ts`:
  - a query that sets the idle deadline to 0 and leaves the cursor open: the database closes the
    transaction once the deadline (1 s) passes and the process exits;
  - a query that turns off the idle deadline and fails on the second batch: without closing the cursor,
    the transaction is no longer there (previously it stayed `idle in transaction (aborted)`);
  - on canceling, what was running is cut off on the server within seconds, even if the query removed
    its deadline and the session had given it a minute;
  - if the cancel request does not arrive (a TCP intermediary in front of the database that drops it),
    what was running still ends at its deadline and the slot comes back: with cap 1, the following read
    works;
  - closing the session with a call in progress, and canceling with the store running: what was running
    is cut off, without `pg_terminate_backend`;
  - with the cap at 2, six reads of `pg_sleep(120)` canceled one after another: after a while there are
    no more than two read connections and nothing is still sleeping. Without the fix it counted six.
- The two `pg_terminate_backend`s are gone.

**The tests that changed**, in `postgres.test.ts`. None loosens what it checked: where the deadline used
to end what was running, the deadline is now deliberately long, so only the cancel can end it in time.

- "lo que queda corriendo en el servidor al cancelar termina con su plazo" (1.5 s deadline; the process
  exits in less than 6 s) was split in two:
  - "al cancelar, lo que corría se corta en el servidor…": 60 s deadline; the process exits in less than
    5 s;
  - "si el pedido de corte no llega…": the previous one as is (1.5 s and 6 s), with the reads going
    through the intermediary that drops the cancel. It also checks that it dropped exactly one request
    and that the slot comes back.
- "cerrar la sesión con un llamado en curso…": before `pg_sleep(2)` with a 5 s deadline, a fixed 150 ms
  pause and `pg_terminate_backend` at the end. Now `pg_sleep(30)` with a 60 s deadline, it waits to see
  the process sleeping, and at the end requires the process to exit in less than 5 s.
- "cancelar suelta la conexión y el almacén sigue andando": before `pg_sleep(3)` with a 5 s deadline and
  `pg_terminate_backend` of whatever stayed active. Now `pg_sleep(60)` with a 120 s deadline, and it
  requires that nothing of the role stay active after 5 s.

## For the tasks that follow

- **Another implementation of the store** (an embedded engine, outside the account's database) cannot
  use a common transaction with the account. It has to guarantee the same in another way: that no load
  puts its table in place between the removal and the account's step, and that, if the step fails, the
  table stays. For example: taking the connection's lock in the account's database, setting the table
  aside, running the step and removing it only if it committed. The conformance suite tests what is
  observable from outside.
- **The account's step has to be short.** It runs holding the connection's and the table's locks: it
  must not wait for anything external. The same applies to `ReplaceTableRequest.account` (point 5).
- **Another implementation of the store**, on loading, has to guarantee the same as point 5: that no
  table can be queried without its row saying it is its own.
- Whoever calls `removeMaterialization` receives `conflict` when a load took the name;
  `files.ts` already treats it so.
- **Proposal:** declare `cancel` in `POSTGRES_STORE_CAPABILITIES`. It is already true today (canceling
  cuts off on the server), but it changes what the app expects of the session, and it was not asked for.
- **Proposal:** send the cancel request encrypted when the connection is encrypted.

## What remains open

- **The strict server-side cap, at every instant.** Today it holds after a short delay: while the cancel
  arrives (milliseconds), the server may have one read connection more than the cap (above, point 4).
  For it to always hold, the pool would have to wait for the server to answer the cancel before
  releasing the slot, and today that depends on non-public parts of `pg`.

- **`transaction_timeout` in Postgres 17.** ADR 0059 (point 4) showed that, in 17, a query that raises
  and lowers `transaction_timeout` leaves the statement's and the idle deadline unarmed. The Postgres
  connector disarms it before and after each batch; the store's session does not yet. It was not part of
  the request, and CI runs 16: it has to be tested by hand against a 17, as in 0059.
- The removal of a whole connection (`deleteConnection`) with an old load that is still alive has no new
  test of its own. That path was already blocked by the deleted-connection mark (`isGone`, ADR 0064),
  and goes through the same `removeMaterialization` the tests above test.

## Changes from the review (2026-11-20)

A review of its own, before going into main, against Postgres 16.16 and against a real connection
intermediary (PgBouncer 1.26.1 in transaction mode, in a separate container). Two
serious findings, fixed on the task's branch: the first, a deep one; the second, a run
the PR claimed and that cannot be reproduced.

**Serious: behind a connection intermediary, the cancel request was always lost.** When releasing with
an error, the pool started opening the request's socket and, in the same step, closed the connection
(`client.end()` cuts the socket if there is a query in progress). The close arrived before the request.
Against Postgres directly it does not matter: the process is busy and does not look at its socket. An
intermediary does look: it recognizes the request by the key it gave the client, and it no longer knows
a client that has closed.

- Measured with the PR's pool through PgBouncer: the `pg_sleep` was still running after 6 seconds and
  the intermediary logged `failed cancel request`. Nothing showed up in the app's log. Directly, the
  process exited in 6 ms.
- With each lost request the slot came back right away, so the server accumulated one read connection
  for each canceled read: with cap 2 and six canceled, six. That is what another change asked to fix,
  and the ADR said that an intermediary "forwards it to the right connection".
- **The fix** (`reader-pool.ts`): the connection is closed only once the request is delivered. The pool
  sends the request and waits for whoever receives it to close that socket: Postgres closes it after
  notifying the process, and the intermediary after forwarding it. The pool no longer closes its side as
  soon as it writes (which is what a Postgres client does). If the request cannot be delivered, it waits
  at most `cancelTimeoutMs` and closes anyway. Throughout, the connection keeps its slot and is not
  given to anyone. `cut` can no longer throw at whoever releases: if opening the socket throws an error,
  it is logged and the close proceeds.
- Measured with the fix through PgBouncer, with two reads at once: the canceled one exits in 8 ms
  (`successfully sent cancel request`) and the other finishes whole.
- **Tests, which fail without the fix:**
  - `postgres.test.ts`, "detrás de un intermediario de conexiones, cancelar corta igual…": the reads go
    through an intermediary that only forwards the request of a client that is still connected (like
    PgBouncer). Without the fix it drops it, and the process keeps sleeping;
  - `reader-pool.test.ts`, "si el pedido de corte no se entrega…": with the request delayed on the way,
    whoever asks for a connection waits for the request's deadline (1.5 s in the test), the warning is
    logged, and they receive a different database connection. Without the fix the slot came back right
    away.

**Serious, by the rule of runs: "si el pedido de corte no llega…" does not pass with the previous
code.** The PR, this ADR and the log said that that test also passed with the previous code. With the
previous `reader-pool.ts` it fails: it requires the intermediary to have dropped a request, and the
previous code sent none. The test is right; the sentence was wrong. Corrected here ("How it is tested")
and in the log.

**What changes in cost.** With the request delivered, nothing noticeable (milliseconds). If it cannot be
delivered (the network does not answer), each connection released with an error keeps its slot up to 5
seconds plus the close. Before it came back right away, while what had been running was still on the
server.

**What the review tested and is right:**

- each new test of the PR fails on reverting only its part (`postgres-session.ts`,
  `reader-pool.ts`, `service.ts`, and the `read committed` of `begin`);
- the row and the table stay in agreement in 450 rounds of two removals and two loads at once, with two
  stores on the same database and random offsets, and with the old load that puts its table before
  the removal and closes afterwards. The account and the store always live in the same database
  (`factory.ts` gives the store the app's pool);
- no app transaction holds a row while it calls the store;
- the idle deadline also holds if the query turns it off at session level (`set_config(…, false)`) or on
  the last batch, and `reset all` and `discard all` do not run (syntax error);
- canceling a read that already finished sends no request, and the connection goes back to the pool;
- deleting a connection (`deleteConnection`) with an old load still alive, in all three orders (the load
  puts its table before the removal, between the removal and `dropConnection`, and after the deletion):
  no row, table or schema is left, and the load ends with `conflict` or with `connection_removed`. With
  a draft, which is not committed.

**Remains open, besides what is below:**

- **The strict cap does not require private parts of `pg`.** The session knows when what was running
  finished (the promise of its query). If it passes that to the pool on release, the pool can wait for
  the cancel error, with a deadline, and close properly with the close notice: the slot would come back
  once the server process is gone. Queuing a query behind the running one does not work: `pg` marks it
  as deprecated.
- The minor ones go in the review report (review PR), for an issue.

## Changes from the review (2026-11-22)

A review of its own of point 5, before going into main, against Postgres 16.16. **The product code did
not change**: the step runs where point 5 says and the review could not make the row and the table
disagree. Two serious findings, both about maintenance (of the tests and of a claimed run), fixed on the
task's branch. None of phase level.

**Serious: the tests did not demonstrate what the fix promises.** The new step and the previous one were
broken on purpose, one thing at a time, and `service.test.ts` and `postgres.test.ts` (which includes the
conformance suite) were run. Three breakages stayed green:

- **The step in a transaction of its own, before the one that changes the table.** That is the reverse
  of another change: if the process dies between the two, the row is left ready with the new load and
  the table is the previous one. The PR's tests kill the load after the step has run, and there it does
  not matter in which transaction it ran. New test: "el paso corre en la transacción que cambia la
  tabla…". With the step run but not committed, the step's transaction sees the ready row and the table
  with this load's number; from outside, the row `loading` and the table with the previous one's number.
- **The step without requiring the load number.** The store checks that the row names the load before
  changing the table, but does not lock it, and taking the name does not ask for the connection's lock:
  another load may take it between that check and the step. There the only thing preventing the other's
  row from being marked ready is the step's condition, and no test reached that point. New test: "si
  otra carga toma el nombre entre la mirada del almacén y el paso de la cuenta…".
- **Without the store's check** (`superseded`, from before). In main, removing it turned three tests
  red. With the PR, none: the step also requires the number and covers it. It is still the only thing
  that guards anyone loading with a number and no step (`ReplaceTableRequest.loadId`). New test: "el
  almacén no pone la tabla de una carga que la fila ya no nombra, tampoco sin paso de la cuenta".

With the three tests, each breakage turns red. The first two also fail with the previous code; the third
covers something that predates this and passes with the previous code.

**Serious, by the rule of runs: not all the new tests fail with the previous code.** This ADR said "the
new tests fail with the previous code" and the log, "the five of `service.test.ts` fail". With main's
`postgres.ts`, `service.ts` and `types.ts`, of the six that `-t 324` selects, five fail (the
reproduction and four new ones) and one passes: "si otra carga tomó el nombre mientras esta corría…".
The tests are right; the sentences were wrong. Corrected here (point 5, "It is tested") and in the log.

**What the review tested and is right:**

- **Real deaths.** A child process that loads and is killed with `SIGKILL` at four points (after taking
  the name, building the waiting table, inside the transaction with the step already run, and after
  committing without having responded), on a first load and on a refresh. In the eight cases the row and
  the table agree (columns, count, origin and load number): at the first three points what was there
  before stays whole (no table, if it was the first load) with the row `loading`; at the fourth, the new
  one is whole with the row `ready`. With a throwaway script, not committed.
- **The remaining hour** when the process dies before committing. Refreshing and removing answer
  `conflict` (`loading`); querying reads the previous table (or there is no table, if it was the first
  load); once the hour passes, a load relieves it and it is left ready. That is what point 5 says. What
  it does not say is in "What remains open", below.
- **Waits inside the step.** With another transaction holding the load's row, the space's or the
  person's (the ones the audit needs), the step waits at most the lock's deadline (`lock_timeout`),
  fails, the previous table stays, the connection goes back to the pool and it can be loaded again right
  away.
- **500 rounds** of three loads (one given up as abandoned, one that takes it over) and two removals at
  once, with two stores on the same database and random offsets: after each round the row's columns,
  count and origin match the table's. No deadlock or expired deadline.
- **`materialize`'s `catch`.** Without the `loading` condition, or without returning the load that was
  left ready, the lost response test gives red. If the commit is still in flight when the `catch` runs,
  its `update` waits for the row, which the store's transaction has held since the step, and decides
  with what was committed.
- **Nothing was loosened.** The conformance suite and `service.test.ts` only added lines (plus removing
  the `skip`). Removing the `read committed`, the number noted on the table or the whole step still
  gives red, with the PR's suite and with main's.
- **The isolated role does not change.** The step runs with the app's credential, on the connection of
  the app's pool that the store uses to change the table. The PR does not touch permissions, roles or
  the read session.
- **Both paths go through the step.** Files (`files.ts`) and API resources (`resource-load.ts`) load
  only through `materialize`; nobody else calls `replaceTable`. Removal (`dropTable`) did not change.
  The callers' tests (131, in `apps/web`) pass.

**Remains open.** It goes in the review report (the review PR), for its issues.

From before, outside this fix:

- **Serious: the file that feeds the table is recorded in a separate transaction** (`linkUpload`, in
  `files.ts`), after `materialize`. For a files table, the origin is not on the row but in `file_upload`
  (ADR 0091, point 3), so another change leaves it out. Reproduced by preventing any account transaction
  from running after the load committed, when replacing a table with another file: the table and its row
  are those of the new file; the screen keeps showing the previous one, with its options; the new one
  stays as a pending file and the cleanup deletes it at 24 hours, even though ADR 0040 promises to keep
  the file while its table exists; and "load again" with what the screen shows brings the previous data
  back. It is the same family as another change, on the file's side. This fix neither introduces nor
  worsens it, and `files.ts` belongs to another thread: it was not touched. Proposal: have `materialize`
  accept from the caller one more step for the same transaction, and have `files.ts` record the file
  there.
- **"Until the one-hour takeover" is not automatic.** Nothing takes over the row on its own: it stays
  `loading` until a person loads again or removes the table, once the hour has passed. And while some
  row of the connection is `loading`, however old, the connection's result cache is not used
  (`storeStamp`, in `query-cache.ts`, ignores age; its comment still refers to the window another change
  closed).
- **Taking the name at the same time as a removal** may return `internal` ("The materialization row is
  missing"): the load collides with the row the removal is removing and then does not find it. It
  happened 9 times in the 500 rounds. It leaves nothing wrong; the person sees an internal error.
- **`inTransaction` does not check what `commit` returned.** If an account step swallowed a database
  error, the transaction would be left aborted, `commit` would roll it back without an error and the
  store would report success. Today's two steps swallow nothing.
- **No test covers the deleted-connection mark inside the table change** (`isGone`, in `replaceTable`):
  removing it, all the store's tests pass. The review further above tested it with a throwaway script
  that was not committed.

From this fix, minor ones:

- **A lock deadline that expires inside the step** surfaces as the database's raw error (the row is left
  `internal`). The same deadline in the table change surfaces as "the table was busy".
- **The new conformance suite case alone does not catch** a step that runs in another transaction (with
  the pool instead of the change's connection). The tests of `service.test.ts`, which belong to this
  implementation, catch it.

## Changes in other ADRs

Notes in [0033](0033-materialization-store.md) (removing, canceling and task 11), in
[0045](0045-shared-connection-cap-for-the-store-and-tests.md) (the slot exception and what it left
open), in [0056](0056-removing-a-connection-without-losing-its-data.md) and in
[0059](0059-deadline-of-each-batch-in-the-postgres-connector.md) (what they deferred to another change),
and in [0064](0064-files-each-connection-has-its-own-tables.md) (what it said of other changes).
