# 0134. The deadline cut reaches the server

Date: 2026-11-24. Status: accepted, reviewed (see "Changes from the review"). Fix (N4, with a review of its
own), which came out of the review of [ADR 0088](0088-the-database-pool-cuts-what-does-not-answer.md) ("Changes
from the review", serious one 2). It touches the pool the whole app uses (`packages/db/src/pool.ts` and
`client.ts`). Neither is in `docs/templates/sensitive-routes.md`. It changes what ADR 0088 said happens when a
deadline expires; a note there points here. What is marked as a proposal was not asked for.

## What was happening

When the deadline of a statement expired, the pool closed the connection on its side and released its place
instantly. The server did not find out while the statement was running or waiting for a lock. The review of ADR
0088 measured it with a pool of 2, a deadline of 300 ms and a table taken by another session. Twelve loose
`insert` failed with the deadline error and left 12 processes on the server. On releasing the table, the 12 rows
were written. With a dead network, the cut session stayed idle in its transaction, with its locks, until the
server took it for dead.

## Decision

### 1. On expiring, the connection is retired, and the cut is delivered before closing it

Whoever asked for the statement receives their error when the deadline expires, as before, without waiting for
anything else. What is asked afterwards through that connection fails with the same error, without reaching the
database, also as before. What is new is the **retirement** of the connection, which runs apart and never fails
towards whoever called:

1. **The cancel request**, that of the Postgres protocol, through a separate socket. It is a 16-byte packet with
   the process number and the key the server gave that connection on opening it, as in the store's read pool
   ([ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md), point 4). It is **delivered** when the other
   side closes that socket: Postgres closes it when it has already attended it, and a connection intermediary,
   when it has already passed it on. It has its deadline (`cancelTimeoutMs`, 5 s by default). If it is not
   delivered (the socket fails or the deadline expires), the `db.cancel_failed` warning stays in the log and the
   retirement goes on.
2. **The close, only once the request is delivered** (or at its deadline). First it waits for the database to
   answer the statement under way: with the error of the cut, or with its result if it managed to finish. Then it
   says goodbye with `pg`'s `end`: with no statement under way, `end` sends the close notice and waits for the
   server to close its side. This whole step has its deadline (`closeTimeoutMs`, 2 s by default). When it
   expires, the socket is cut and the `db.cancel_failed` warning stays (from the review): the server did not
   release the connection, and what was running may still be there.

**Why in that order.** Asking for the cut at the same time as the close was already tried in this repo, and the
review of ADR 0069 marked it serious. Behind a connection intermediary, the request is always lost: the
intermediary recognizes it by the client's connection, and that connection has already been closed. Against
Postgres directly it is not noticed, because Postgres does not look at that connection to attend the cut.

### 2. The place comes back when the server released the connection

**Of the two options of the issue, the first, and one step more.** The place of the connection in the pool stays
taken until the retirement ends. With the request delivered, that is when the server closed its side after the
close notice. The server closes that socket only when its process is already gone, so **the server never has
more connections of this pool than the cap** (`DATABASE_POOL_MAX`), as before ADR 0088. It is what was
measured: the tests count the server's processes at the instant the pool releases the place, without waiting,
and none is left (see "Tests").

The store's read pool returns the place on delivering the request, and for a few milliseconds it may have one
connection too many for each one being cut (ADR 0069, "Left open"). Here the database's answer and the close are
also waited for, which is what that ADR left as the root fix. It costs some more milliseconds for each statement
cut with a healthy network.

**How.** `pg-pool` takes the connection out of its count on releasing it, before closing it: releasing it
instantly would let another one be opened in its place. The pool gives each lent connection a `release` that, if
the connection expired, hands it to `pg-pool` only when the retirement ends, and with the deadline error:
drizzle releases it without error, and that way `pg-pool` discards it. Until then `pg-pool` counts it among its
own. Whoever asks for a connection meanwhile waits, with the deadline for asking for a connection. `pool.end()`
waits for the retirements.

**If a retirement deadline expires** (the request did not arrive, or the server did not close in time), the
socket is cut and the place comes back. The server process may go on until its statement finishes or until it
notices the client left (point 4). For that while, **the server has one connection of this pool more than the
cap for each retirement that ended that way**, as happened with all of them before this fix. It happens when:

- the network died. Then the instance cannot open new connections over that network either, so connections do
  not pile up on the server: the one that was already there stays;
- the request does not arrive although the network is healthy (a firewall that does not let a second connection
  through, or an intermediary that drops the request). Each cut statement leaves its process until it finishes.
  A connection intermediary also puts its own cap towards the server.

In both cases the `db.cancel_failed` warning stays in the log: when the deadline for delivering the request
expires, and again when that of the close expires. The protocol does not confirm delivery, so an intermediary
that closes the request's socket without passing it on looks the same as one that passed it on: there the
warning that stays is that of the close (from the review; before, none stayed). Past the retirement deadline, the
connection counts towards the server's `max_connections` and not towards the pool's cap.

**The retirement deadlines and that of asking for a connection.** With a dead network, a place takes at most
5 s + 2 s = 7 s to come back. It is less than the default deadline for asking for a connection (10 s): whoever
waits for that place receives it within their deadline. If an installation lowers
`DATABASE_CONNECT_TIMEOUT_SECONDS` below 7, whoever waits fails with the usual error
(`timeout exceeded when trying to connect`). It is an error in plain sight; nothing is lost.

### 3. One statement at a time through a connection with a deadline

`pg` queues the statements asked of a connection while another one is under way, and sends the next one when the
database answers the previous one. With the connection open until the cancel request is delivered, the next one
would go out **after** the cut: a statement that had already answered with an error would reach the database
and, loose, would be written. It did not happen before because the close cut the socket instantly.

Now the pool passes `pg` one statement at a time for each connection with a deadline, and the others wait in a
queue of its own. When the connection expires, those in the queue fail with the same error without reaching the
database. Each one's deadline keeps counting from when it is asked for, as before (ADR 0088, minor one 4).
Connections without a deadline (the migrations) keep `pg`'s queue: none expires.

**The next one goes out only when `pg` can send it** (from the review). `pg` answers the database's error as soon
as it arrives, before the notice that the database is ready for another statement, and what is asked of it in
that while it keeps in its queue until the notice arrives. After a statement the database answered with an
error, the next one waits in the pool's queue until `pg` notifies that it became free (`drain`) or that the
connection ended (`end`). That way `pg` never has a statement saved and unsent, and expiring the connection
always reaches everything that did not go out.

### 4. The session tells the server to let go of a client that left

For when the cancel request does not arrive. Each connection of the pool puts in its session, on opening:

| Setting                               | Default | Why that value                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `idle_in_transaction_session_timeout` | 60 s    | The app's transactions only talk to the database (ADR 0088 checked it in those that take rows; this fix glanced over the others): between two statements milliseconds pass. A minute leaves a margin of a thousand times, and releases in a minute the locks of a dead client. Meanwhile, what waits for them fails at its deadline (30 s the short one), in plain sight |
| `tcp_keepalives_idle`                 | 30 s    | The same the migration transaction puts (ADR 0054). The server notices a client that disappeared without closing after 30 s without traffic plus three notices every 10 s: a minute, instead of the system's two hours. Besides the locks, an idle connection of a dead instance takes a place of `max_connections`                                                      |
| `tcp_keepalives_interval`             | 10 s    |                                                                                                                                                                                                                                                                                                                                                                          |
| `tcp_keepalives_count`                | 3       |                                                                                                                                                                                                                                                                                                                                                                          |

The idle deadline can be changed on opening the database (`idleInTransactionTimeoutMs`, like those of the
retirement): the tests use it. There is no new configuration variable. A transaction that must stay idle for
more than a minute puts its own with `set local`, as `reseal.ts` already does.

**What they cover and what not.** Both serve an **idle** session, inside or outside a transaction: the database
is waiting to read from the client, and notices it left. A session that runs a statement, or that waits for a
lock, does not read its socket: it notices the client left only when the statement finishes. That case is covered
by the cancel request, and if the request does not arrive (dead network), the statement goes on until it
finishes. If it is a loose write, it stays written although whoever asked for it received an error ("Left open"
of the PR). `client_connection_check_interval` would cover that case on systems that admit it: it is a proposal
(below).

**They go with a statement on opening, not as startup parameters.** A connection intermediary rejects startup
parameters it does not know, and the app can come in through one (`docs/installation.md`, serverless mode).
They go inside the connection's `connect`, before handing it to `pg-pool`: that way the deadline for asking for
a connection covers them. If the database does not admit one of them, they are put one by one and it goes on
without that one. If it fails for another cause, the connection is closed and asking for it fails with that
error.

**Behind a connection intermediary in transaction mode, these settings do not reach** (from the review, measured
with PgBouncer 1.26.1). The opening statement leaves them in the intermediary's connection to the database that
attended it. One the intermediary opens afterwards does not have them: in the measurement it had the idle
deadline at `0`, and a transaction idle for 4 s with a deadline of 1.5 s was not cut. There the deadline goes in
the intermediary (its own deadline for an idle transaction) or in the database role
(`alter role … set idle_in_transaction_session_timeout`), which holds for every connection the intermediary
opens with that role. `docs/installation.md` says it. With a direct connection, or with an intermediary in
session mode, each connection of the pool is a database session and carries them.

### What does not change

- Whoever calls receives the deadline error when it expires, with the same reason and the same deadline.
- A cut transaction is never committed.
- Migrations still have no statement deadline (ADR 0054), and their turn is a lock wait: active, not idle, so
  the idle deadline does not reach it.
- Without deadlines (the console commands, the tests), the pool is the previous one, with its signs of life. Its
  session carries the settings of point 4 all the same.

## What is assumed, and what happens if it fails

- **That the server, or the intermediary, accepts a second connection for the cancel request.** The request does
  not open a session, does not ask for a password or take a place, and Postgres attends it even when full. If it
  cannot be delivered, what point 2 says holds: a warning, the place comes back at the retirement deadlines, and
  what was running goes on in the server until it finishes, as before this fix. A loose statement that went on
  may be written: it is a whole write the app asked for. Nothing is lost or corrupted.
- **That whoever receives the request closes that socket only when it has already attended it.** That is how
  Postgres 16 does it, and how PgBouncer 1.26.1 does it, measured in the review of ADR 0069. If an intermediary
  closed it before passing it on, or closed it without passing it on, the connection could close before the
  request arrives: what the previous point says holds, with the close warning instead of the delivery one.
- **That the server closes the connection only when its process is gone.** The tests measure it (at the instant
  the pool releases the place, the server no longer has the process). If a version closed earlier, the cap would
  hold shortly after, by milliseconds, as in the read pool.
- **That `pg` saves the process number and the key in `processID` and `secretKey`.** `@types/pg` does not declare
  them: they are read with `Reflect.get` and checked. If a version changes them, no request is sent, the
  `db.cancel_failed` warning stays at each cut, and what holds for not delivered holds. The measurement of the
  twelve `insert` notices it.
- **That the cancel request goes unencrypted**, like that of the read pool (ADR 0069): it carries the process
  number and the key of a connection that is discarded, nothing of the statement or of the role's password.
- **That the request does not cut another's statement.** It goes only to a connection that is discarded, and
  after the expiry that connection sends nothing more (point 3). If the statement had already finished, the
  database ignores the request.
- **That no transaction of the app stays idle for more than a minute.** If one did, the database cuts it: that
  operation fails with an error in plain sight and is undone whole. Nothing is lost or corrupted; the fix is a
  `set local` in that transaction.
- **That the app comes into the database directly, or through an intermediary in session mode, or that whoever
  installs behind one in transaction mode put the idle deadline in the intermediary or in the role** (from the
  review). In transaction mode, the session settings stay in the intermediary's connection to the database that
  received them, which may afterwards attend another client of the same user and database (only this app, with
  the same values), and the intermediary's other connections do not have them. There the server's signs of life
  look at the intermediary, not at the instance. If it fails (transaction mode and nobody set the deadline): a
  transaction whose instance died without closing stays idle with its locks until the intermediary notices its
  client left, as before this fix. What waits for those locks fails at its deadline, in plain sight. Nothing is
  lost or corrupted.
- **That a connection that failed without a deadline does not go back to the pool** (from the review). The queue
  of point 3 looks after statements with a deadline. One without a deadline (`"none"`, only migrating) that the
  database answers with an error leaves `pg` waiting for the ready notice; if that connection went back to the
  pool and were lent with a deadline before the notice, the window of serious one 1 of the review would hold.
  Today it does not happen: migrating releases with an error the connection that failed
  (`client.release(failed)`), and `pool.query` releases with the error.
- **The cost.** One more trip to the database on opening each connection (the settings). With a healthy network,
  each cut statement keeps its place some more milliseconds.

## Tests

`packages/db/src/pool-cancel.test.ts`, against Postgres. The retirement deadlines are of hours and the test
releases them (`controlDeadlines`, ADR 0115): what is healthy never runs against them.

- **The measurement of the issue:** pool of 2, deadline of 300 ms, a table taken by another session and twelve
  loose `insert`. After each cut the server has at most 2 processes of the pool. On closing the pool none is
  left, counted at that instant. On releasing the table no row is left. The 300 ms deadline is a real one: in
  that pool the only thing asked for is what waits for the table.
- **Behind a connection intermediary** (a test one that only passes on the request of a client that is still
  connected, like PgBouncer): the request passes, none is dropped, the server releases the connection without any
  retirement deadline expiring, and the row is not left.
- **The place:** with two cancel requests held back in the intermediary, whoever asks for a third connection
  waits (`waitingCount` 1) and the server has 2 processes. On releasing them, the third comes in.
- **Two loose statements at once through a lent connection:** both fail with the same error and neither is
  written.
- **The request that cannot be delivered** (the intermediary receives it and never answers): whoever called
  receives the usual error at expiry, the place stays taken until the retirement deadlines, the warning stays,
  the pool attends again, and there are no uncaught exceptions.
- **The dead network**, with `startStallingProxy(url, { keepServerOpen: true })`, the new mode of the tests'
  intermediary, which does not pass the pool's close on to the database. A transaction writes a key and waits for
  a taken table, all in a single trip to the database, so that no healthy part stays idle. Another loose write of
  the same key is cut at its deadline and does not stay. The network of the first one is jammed and its deadline
  expires. The cancel request comes in through a new connection, which the jam does not reach: it models a
  network that died for that connection and not for all of them. The statement is cut and the session stays idle
  in its transaction, with the key taken. The pool's close does not reach the database. The database cuts the
  session by itself, by its idle deadline (1 s in the test), and nothing is left written. Another test pins down
  that the new mode does not pass the close on to the database.
- **The session:** each connection carries the four settings, with the default values or with another idle
  deadline.

`pool.test.ts`: "lo que se pide después por esa conexión…" stated that the place came back the instant it was
released. Now it states that it stays taken while it is retired, that whoever asks waits, and that the place
comes back at the close deadline, because the jammed network does not let the database release it.

With main's `pool.ts` and `client.ts` seven of the eight new tests and the changed one go red (corrected in the
review: it said "las ocho"). The eighth, "el intermediario de la red muerta no le pasa el cierre a la base",
does not use the pool: it pins down the new mode of `test-proxy.ts` and passes with any `pool.ts`. In the
measurement, the server has 3 processes at the third cut, with a cap of 2.

Each rule broken on purpose, one at a time, without leaving it in the repo:

| Broken rule                                                                                    | Tests that go red                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The close at the same time as the cancel request (`stream.end()` without waiting for delivery) | 6 of 25: "detrás de un intermediario…" (the intermediary drops the request), "el lugar…", "dos sentencias…", "el pedido que no…", "la red muerta…" and "lo que se pide después…" |
| The place comes back on releasing the connection, without waiting for the retirement           | 6 of 25: "el lugar…" (the pool opens a third one), "detrás de un intermediario…", "dos sentencias…", "el pedido que no…", "la red muerta…" and "lo que se pide después…"         |
| Without the session settings                                                                   | 2 of 25: "la red muerta…" (the session stays with the key taken) and "la sesión…"                                                                                                |
| Without the queue of its own: each statement goes straight to `pg`                             | 1 of 25: "dos sentencias…"                                                                                                                                                       |

The measurement of the twelve `insert` does not fall with any of the four: against Postgres directly, the request
arrives although the connection is closed earlier, and with a healthy network the process leaves in
milliseconds. It falls with main's code, which does not send the request.

## For the tasks that follow

- **Proposal:** `client_connection_check_interval` in the app's session, so that the server cuts a statement
  under way whose client left (the case that is left open in point 4). The migration already puts it in its
  transaction (ADR 0054) and goes on without it where the system does not admit it. A test on a system that
  admits it is needed.
- **Proposal:** a single code for the cancel request. Today it is in `reader-pool.ts` (store, sensitive path) and
  in `pool.ts`, the same. It could live in `@mixto/db` and the store use it.
- If an installation needs other retirement or session deadlines, they go as `DATABASE_*` variables, with the
  compose of server mode (ADR 0088, "Changes from the review", 1).
- A transaction of the app that has to stay idle for more than a minute (waiting for something that is not the
  database) puts its `idle_in_transaction_session_timeout` with `set local`, and its why in its ADR.
- Tests that need a database that does not find out the client left use
  `startStallingProxy(url, { keepServerOpen: true })`; `close()` also cuts those connections.

## Changes from the review (2026-11-24)

A review of its own, before entering main (Fable 5.2, high effort), against the thread's Postgres 16 and against
a real connection intermediary (PgBouncer 1.26.1 in transaction mode, in a separate container). Four serious
ones, all of maintenance, fixed on the task's branch: one of substance, one by the rule of the runs and two by
the rule of what is assumed (the PR says what happens if it fails, and it has to be what happens).

**What was repeated and matches.**

- The measurement of the issue: with main's code, 12 processes on the server and the 12 rows written on
  releasing the table. With this one, 1 process at most after each cut and no row.
- The same measurement through PgBouncer in transaction mode: the twelve cuts, twelve requests the
  intermediary notes down as `successfully sent cancel request`, no row and no warning.
- **A cancel request does not cut another client's statement** in that PgBouncer. Two instances shared the
  intermediary's only connection to the database. One cut 389 statements that lasted almost the same as their
  deadline (some finished just before and others just after), while the other ran 1627 short statements: none of
  these was cut. The intermediary dropped the requests that arrived late (`cancel request for idle client`).
  With a PgBouncer before 1.18 it was not measured.
- The gate, on main 0e7992a and the tip f09a364: green, with the same figures of the PR and the two
  declarations.
- The four rules broken one at a time go red with the figures of the table (6, 6, 2 and 1 of the 25 tests of
  then; with those of the review there are 29).

### 1. Serious, fixed: a statement that had already answered with an error went out behind the cut

Point 3 says that after the cut nothing more goes out through the connection. There was a window where it did.
`pg` answers the database's error as soon as it arrives, before the notice that the database is ready for
another one (`ReadyForQuery`); the database sends the two separately. The pool passed `pg` the next one of its
queue at that moment, and `pg` kept it in its own until the notice. If the connection expired in that while, the
pool no longer had that statement in its queue: it answered with the deadline error, asked for the cut (which
found nothing to cut) and waited for the answer. When the notice arrived, `pg` sent the statement, and loose it
was written.

- **Reproduced** with an intermediary that holds back the notice that follows an error: `select 1/0` and a loose
  `insert` asked at once through a lent connection. The deadline of the `insert` expires, it answers with the
  deadline error, and on releasing the notice the row is written.
- It is narrow: a deadline has to expire between the two messages, with another statement waiting behind one
  that failed. Nothing in the app today asks for two loose statements at once through a lent connection. But it
  depends on two things not happening at once, and it is exactly what the queue of its own exists to prevent. It
  is of maintenance: the write that stays is whole and the app asked for it.
- **The fix** (`pool.ts`, `leaveWhenReady`): after a statement the database answered with an error, the next one
  goes out when `pg` notifies that it became free (`drain`) or that the connection ended (`end`). Until then it
  stays in the pool's queue, where expiring the connection makes it fail without reaching the database. With an
  answer without error `pg` can already send another, and with an error that is not from the database (the
  connection dropped) nothing goes out any more: in both cases it goes on as before.
- **It is assumed** that `pg` delivers the database's error as `DatabaseError`. If a version changed it, the
  window comes back and the first test below goes red. And that a connection that failed without a deadline does
  not go back to the pool ("What is assumed").
- **Tests** (`pool-cancel.test.ts`, "la fila de una conexión con plazo, cuando la base contesta con un error"):
  - "la que espera detrás de una que falló no sale detrás del corte…": without the fix it goes red, with the row
    written;
  - "si la conexión se cae antes del aviso de lista, la que espera falla al tiro…": it looks after the `end`
    path;
  - "varias a la vez dentro de una transacción, y una falla con un error de la base…": a `Promise.all` inside
    `db.transaction` does not hang or wait for its deadline, and nothing is left written.

### 2. Serious, by the rule of the runs: "the eight new tests go red with main" does not reproduce

This ADR and the logbook said that with main's `pool.ts` and `client.ts` the eight new tests and the changed one
went red. Seven and the changed one go red: 8 of 25. "El intermediario de la red muerta no le pasa el cierre a
la base" passes all the same, because it does not use the pool. The test is fine; what was wrong was the
sentence. It matches the gate's figure (9 with that of `reseal.test.ts`). Corrected in "Tests" and in the
logbook.

### 3. Serious, fixed: a cancel request lost in silence left no warning

By the rule of what is assumed. The PR and this ADR said that, if the cancel request is not delivered, the
`db.cancel_failed` warning stays, also with "an intermediary that drops the request". The pool takes the request
as delivered when the other side closes the socket, and that is all the protocol lets one know. An intermediary
that closes it without passing it on looks the same.

- **Reproduced** with an intermediary that closes the request's socket without passing it on: the retirement
  waited for the close deadline and cut the socket, without any warning. The statement went on in the server (one
  process too many that the pool does not count) and, loose, was written on releasing the table. No warning
  stayed either when the request arrived and the server did not release in time.
- **The fix** (`pool.ts`, `closeAfterCancel`): the warning also stays when the close deadline expires
  (`the server did not release the connection in time`). That fact is known: the server did not release the
  connection. With a request that is not delivered at its deadline both warnings stay.
- **Test:** "si el intermediario cierra el socket del pedido sin pasarlo, el retiro termina a su plazo y queda el
  aviso". Without the fix it goes red, and also "si el pedido de corte no se puede entregar…", which now demands
  both warnings.
- The helpers of `pool.test.ts` and `pool-cancel.test.ts` open the pool without sending this warning to the
  tests' output, as they already did with the pool's one.

### 4. Serious, fixed in the documents: the session settings in transaction mode

By the rule of what is assumed. Behind a connection intermediary in transaction mode, the settings do not reach
each connection of the server. Point 4 said that each connection of the pool puts them in its session, and
`docs/installation.md`, that the database closes by itself in a minute an idle session whose instance
disappeared. "What is assumed" named transaction mode without saying what happens there.

- **Measured** with PgBouncer in transaction mode and two instances of one place each, with an idle deadline of
  1.5 s. The two opening statements fell on the same connection of the intermediary to the database. With that
  one busy, what the other instance asked for went through a new connection of the intermediary: it had the
  deadline at `0`, and a transaction idle for 4 s there was committed.
- There is no fix in the pool that does not depend on the intermediary's mode: a session setting belongs to the
  server's connection, and in transaction mode that connection belongs to nobody. What does hold for every
  connection is a role setting or the intermediary's own deadline, and whoever installs puts that.
- **The fix**, in the documents: point 4 and "What is assumed" say what happens and what happens if it fails, and
  `docs/installation.md` says what to put behind an intermediary in transaction mode. **Proposal:** that startup
  in serverless mode check the idle deadline a new connection sees and warn if it is `0`.

### What was looked at and did not change

- The app's transactions and the one-minute idle deadline: all those of `db.transaction` and those that take a
  connection by hand (the store, migrating, re-encryption) were checked. None waits for something from outside
  between two statements. The store load reads the slow source between loose statements, outside the table swap
  transaction.
- The `db.cancel_failed` warning carries the system's message, which brings the database's address and port when
  the request's socket does not connect (`connect ECONNREFUSED …`), as `db.pool_error` already does. It carries
  no user or password.
- `processID` and `secretKey` are read with `Reflect.get` and checked: without `any` or `!`.
- A burst of expired deadlines with the request undelivered leaves each place taken 7 s more (5 + 2). Whoever
  waits for a place receives it within their deadline of 10 s; there is no path where the place does not come
  back: both steps of the retirement end by their deadline.

## Changes in other ADRs

- [0088](0088-the-database-pool-cuts-what-does-not-answer.md): a dated note at the start, and the table, "A
  deadline of its own, which closes the connection" and "What it assumes" say what happens now.
