# 0134. The deadline cut reaches the server

Phase and task: F1

Date: 2026-11-24. Status: accepted, reviewed (see "Changes from the review"). Fix (N4, separately
reviewed), arising from the review of [ADR 0088](0088-the-database-pool-cuts-what-does-not-answer.md)
("Changes from the review", serious finding 2). It touches the app-wide pool (`packages/db/src/pool.ts`
and `client.ts`). Neither is in `docs/templates/sensitive-routes.md`. It changes ADR 0088's account of
what happens when a deadline expires; a note there points here. Anything marked as a proposal was not
requested.

## What was happening

When a statement's deadline expired, the pool closed the connection on its side and freed its slot
immediately. The server never learned of it while the statement was running or waiting for a lock. ADR
0088's review measured it with a pool of 2, a 300 ms deadline and a table locked by another session.
Twelve standalone `insert` failed with the deadline error and left 12 processes on the server. On
unlocking the table, all 12 rows were written. With a dead network, the cut session stayed idle in its
transaction, holding locks, until the server declared it dead.

## Decision

### 1. On expiring, the connection is retired, and the cut is delivered before closing it

The caller gets the error when the deadline expires, as before, without waiting for anything else. Later
requests on that connection fail with the same error without reaching the database, also as before. New
is the connection's **retirement**, which runs separately and never fails the caller:

1. **The cancel request**, that of the Postgres protocol, through a separate socket. It is a 16-byte
   packet with the process number and key the server gave that connection on open, as in the store's
   read pool ([ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md), point 4). It is
   **delivered** when the other side closes that socket: Postgres closes it once it has handled it, a
   connection intermediary once it has forwarded it. It has a deadline (`cancelTimeoutMs`, 5 s by
   default). If not delivered (the socket fails or times out), `db.cancel_failed` is logged and
   retirement continues.
2. **The close, only once the request is delivered** (or at its deadline). First it waits for the
   database to answer the running statement: with the cancel error, or its result if it finished. Then
   it says goodbye with `pg`'s `end`: with no statement running, `end` sends the close notice and waits
   for the server to close its side. This whole step has a deadline (`closeTimeoutMs`, 2 s by default).
   On expiry the socket is cut and `db.cancel_failed` is logged (from the review): the server did not
   release the connection, and what was running may still be there.

**Why this order.** Sending the cancel alongside the close was already tried in this repo, and ADR
0069's review rated it serious. Behind a connection intermediary the request is always lost: the
intermediary recognizes it by the client's connection, already closed. Directly against Postgres it goes
unnoticed, since Postgres does not check that connection to handle a cancel.

### 2. The place comes back when the server released the connection

**Of the issue's two options, the first, plus one step.** The connection's pool slot stays taken until
retirement ends. With the request delivered, that is when the server closed its side after the close
notice. The server closes that socket only when its process is gone, so **the server never has more
connections from this pool than the cap** (`DATABASE_POOL_MAX`), as before ADR 0088. This was measured:
the tests count server processes at the instant the pool releases the slot, without waiting, and none
remain (see "Tests").

The store's read pool frees the slot on delivering the request, and for a few milliseconds may have one
extra connection per one being cancelled (ADR 0069, "Left open"). Here the database's answer and the
close are also awaited, which that ADR left as the root fix. It costs a few more milliseconds per
cancelled statement on a healthy network.

**How.** `pg-pool` removes a connection from its count on release, before closing it: releasing
immediately would let another open in its place. The pool gives each lent connection a `release` that,
if the connection expired, hands it to `pg-pool` only when retirement ends, with the deadline error:
drizzle releases it without an error, so `pg-pool` discards it. Until then `pg-pool` counts it as its
own. Meanwhile requests for a connection wait, within the connection-request deadline. `pool.end()`
waits for retirements.

**If a retirement deadline expires** (the request did not arrive, or the server did not close in time),
the socket is cut and the slot returns. The server process may continue until its statement finishes or
it notices the client left (point 4). Meanwhile, **the server has one connection of this pool more than
the cap for each retirement that ended that way**, as happened with all of them before this fix. It
happens when:

- the network died. Then the instance cannot open new connections over it either, so they do not pile up
  on the server: only the existing one stays;
- the request does not arrive although the network is healthy (a firewall blocking a second connection,
  or an intermediary dropping the request). Each cancelled statement leaves its process until it
  finishes. A connection intermediary also imposes its own cap on the server.

In both cases `db.cancel_failed` is logged: when the request delivery deadline expires, and again when
the close deadline does. The protocol does not confirm delivery, so an intermediary closing the
request's socket without forwarding it looks like one that forwarded it: there, only the close warning
is logged (from the review; before, none was). Past the retirement deadline, the connection counts
toward the server's `max_connections`, not the pool's cap.

**Retirement deadlines vs the connection-request deadline.** With a dead network, a slot takes at most 5
s + 2 s = 7 s to return. That is under the default connection-request deadline (10 s): whoever waits for
that slot gets it in time. If an installation lowers `DATABASE_CONNECT_TIMEOUT_SECONDS` below 7, waiters
fail with the usual error (`timeout exceeded when trying to connect`). It is a visible error; nothing is
lost.

### 3. One statement at a time through a connection with a deadline

`pg` queues statements issued while one is running on a connection, and sends the next when the database
answers the previous. With the connection open until the cancel is delivered, the next would go out
**after** the cancel: a statement already answered with an error would reach the database and,
standalone, be written. Previously this did not happen because closing cut the socket immediately.

Now the pool hands `pg` one statement at a time per connection with a deadline, queueing the rest
itself. When the connection expires, queued ones fail with the same error without reaching the database.
Each one's deadline still counts from when it was issued, as before (ADR 0088, minor finding 4).
Connections without a deadline (migrations) keep `pg`'s queue: none expire.

**The next one goes out only when `pg` can send it** (from the review). `pg` answers the database error
as soon as it arrives, before the ready-for-next notice, and queues anything issued meanwhile until the
notice. After a statement answered with an error, the next waits in the pool's queue until `pg` reports
it is free (`drain`) or the connection ended (`end`). So `pg` never holds an unsent statement, and
expiring the connection always reaches everything unsent.

### 4. The session tells the server to let go of a client that left

For when the cancel request does not arrive. Each pool connection sets in its session on open:

| Setting                               | Default | Why that value                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `idle_in_transaction_session_timeout` | 60 s    | The app's transactions only talk to the database (ADR 0088 checked it in those that take rows; this fix glanced over the others): between two statements milliseconds pass. A minute leaves a margin of a thousand times, and releases in a minute the locks of a dead client. Meanwhile, what waits for them fails at its deadline (30 s the short one), in plain sight |
| `tcp_keepalives_idle`                 | 30 s    | The same the migration transaction puts (ADR 0054). The server notices a client that disappeared without closing after 30 s without traffic plus three notices every 10 s: a minute, instead of the system's two hours. Besides the locks, an idle connection of a dead instance takes a place of `max_connections`                                                      |
| `tcp_keepalives_interval`             | 10 s    |                                                                                                                                                                                                                                                                                                                                                                          |
| `tcp_keepalives_count`                | 3       |                                                                                                                                                                                                                                                                                                                                                                          |

The idle deadline can be changed when opening the database (`idleInTransactionTimeoutMs`, like the
retirement ones): the tests use it. No new configuration variable. A transaction needing to stay idle
over a minute sets its own with `set local`, as `reseal.ts` does.

**What they cover and what not.** Both help an **idle** session, inside or outside a transaction: the
database is waiting to read from the client and notices it left. A session running a statement, or
waiting for a lock, does not read its socket: it notices only when the statement finishes. The cancel
request covers that, and if it does not arrive (dead network), the statement runs to completion. A
standalone write stays written although the caller got an error ("Left open" in the PR).
`client_connection_check_interval` would cover it on systems that support it: proposal below.

**They are set by a statement on open, not as startup parameters.** A connection intermediary rejects
unknown startup parameters, and the app can connect through one (`docs/installation.md`, serverless
mode). They run inside the connection's `connect`, before handing it to `pg-pool`, so the
connection-request deadline covers them. If the database rejects one, they are applied one by one,
skipping it. If it fails for another reason, the connection is closed and the request fails with that
error.

**Behind a transaction-mode intermediary, these settings do not apply** (from the review, measured with
PgBouncer 1.26.1). The opening statement leaves them on the intermediary's database connection that
served it. Connections it opens later lack them: in the measurement one had the idle deadline at `0`,
and a transaction idle 4 s under a 1.5 s deadline was not cut. There the deadline goes in the
intermediary (its own idle-transaction timeout) or on the database role
(`alter role … set idle_in_transaction_session_timeout`), which applies to every connection it opens
with that role. `docs/installation.md` says so. With a direct connection, or a session-mode
intermediary, each pool connection is a database session and carries them.

### What does not change

- Callers get the deadline error on expiry, with the same reason and deadline.
- A cut transaction is never committed.
- Migrations still have no statement deadline (ADR 0054); their turn is a lock wait: active, not idle,
  so the idle deadline does not apply.
- Without deadlines (console commands, tests), the pool is the previous one, with keepalives. Its
  session still carries point 4's settings.

## What is assumed, and what happens if it fails

- **That the server, or intermediary, accepts a second connection for the cancel request.** The request
  opens no session, needs no password or slot, and Postgres handles it even when full. If undeliverable,
  point 2 applies: a warning, the slot returns at the retirement deadlines, and what was running
  continues on the server until done, as before this fix. A standalone statement that continued may be
  written: a complete write the app asked for. Nothing is lost or corrupted.
- **That the receiver closes that socket only after handling it.** Postgres 16 does, and so does
  PgBouncer 1.26.1, measured in ADR 0069's review. If an intermediary closed it before forwarding, or
  without forwarding, the connection could close before the request arrives: the previous point applies,
  with the close warning instead of the delivery one.
- **That the server closes the connection only once its process is gone.** The tests measure it (when
  the pool releases the slot, the server no longer has the process). If a version closed earlier, the
  cap would hold milliseconds later, as in the read pool.
- **That `pg` stores the process number and key in `processID` and `secretKey`.** `@types/pg` does not
  declare them: they are read with `Reflect.get` and checked. If a version changes them, no request is
  sent, `db.cancel_failed` is logged on every cancel, and the undelivered case applies. The
  twelve-`insert` measurement catches it.
- **That the cancel request goes unencrypted**, like the read pool's (ADR 0069): it carries only the
  process number and key of a discarded connection, nothing of the statement or role password.
- **That the request cannot cancel someone else's statement.** It goes only to a discarded connection,
  which sends nothing more after expiry (point 3). If the statement had finished, the database ignores
  it.
- **That no app transaction stays idle over a minute.** If one did, the database cuts it: that operation
  fails visibly and is fully rolled back. Nothing is lost or corrupted; the fix is a `set local` in that
  transaction.
- **That the app reaches the database directly, or through a session-mode intermediary, or that whoever
  installs behind a transaction-mode one set the idle deadline in the intermediary or role** (from the
  review). In transaction mode, session settings stay on the intermediary's database connection that
  received them, which may later serve another client of the same user and database (only this app, same
  values), and its other connections lack them. There keepalives watch the intermediary, not the
  instance. If this fails (transaction mode, deadline unset): a transaction whose instance died without
  closing stays idle with its locks until the intermediary notices its client left, as before this fix.
  Whatever waits for those locks fails at its deadline, visibly. Nothing is lost or corrupted.
- **That a connection that failed without a deadline does not return to the pool** (from the review).
  Point 3's queue covers statements with a deadline. One without (`"none"`, migrations only) answered
  with an error leaves `pg` awaiting the ready notice; if that connection returned to the pool and were
  lent with a deadline before the notice, the window of serious finding 1 of the review would exist.
  Today it cannot: migrations release a failed connection with an error (`client.release(failed)`), and
  `pool.query` releases with the error.
- **Cost.** One extra database round trip per connection opened (the settings). On a healthy network,
  each cancelled statement holds its slot a few more milliseconds.

## Tests

`packages/db/src/pool-cancel.test.ts`, against Postgres. Retirement deadlines are set to hours and
released by the test (`controlDeadlines`, ADR 0115): healthy behavior never races them.

- **The issue's measurement:** pool of 2, 300 ms deadline, a table locked by another session and twelve
  standalone `insert`. After each cancel the server has at most 2 pool processes. On closing the pool
  none remain, counted at that instant. On unlocking the table no row remains. The 300 ms deadline is
  real: that pool only runs what waits on the table.
- **Behind a connection intermediary** (a test one forwarding only requests from still-connected
  clients, like PgBouncer): the request passes, none is dropped, the server releases the connection with
  no retirement deadline expiring, and no row remains.
- **The slot:** with two cancel requests held in the intermediary, a third connection request waits
  (`waitingCount` 1) and the server has 2 processes. On releasing them, the third gets in.
- **Two concurrent standalone statements on a lent connection:** both fail with the same error and
  neither is written.
- **An undeliverable request** (the intermediary receives it and never answers): the caller gets the
  usual error on expiry, the slot stays taken until the retirement deadlines, the warning is logged, the
  pool serves again, and there are no uncaught exceptions.
- **Dead network**, with `startStallingProxy(url, { keepServerOpen: true })`, the test intermediary's
  new mode, which does not forward the pool's close to the database. A transaction writes a key and
  waits on a locked table, all in one round trip, so no healthy stretch stays idle. Another standalone
  write of the same key is cancelled at its deadline and does not persist. The first one's network is
  stalled and its deadline expires. The cancel request goes through a new connection the stall does not
  affect: it models a network dead for that connection, not all. The statement is cancelled and the
  session stays idle in its transaction, holding the key. The pool's close never reaches the database.
  The database cuts the session itself, by its idle deadline (1 s in the test), and nothing is written.
  Another test pins down that the new mode does not forward the close.
- **The session:** each connection carries the four settings, with defaults or another idle deadline.

`pool.test.ts`: "lo que se pide después por esa conexión…" asserted the slot returned immediately on
release. Now it asserts it stays taken during retirement, waiters wait, and the slot returns at the
close deadline, because the stalled network keeps the database from releasing it.

With main's `pool.ts` and `client.ts`, seven of the eight new tests and the changed one go red
(corrected in the review: it said "las ocho"). The eighth, "el intermediario de la red muerta no le pasa
el cierre a la base", does not use the pool: it pins down `test-proxy.ts`'s new mode and passes with any
`pool.ts`. In the measurement the server has 3 processes at the third cancel, with a cap of 2.

Each rule deliberately broken, one at a time, not committed:

| Broken rule                                                                                    | Tests that go red                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The close at the same time as the cancel request (`stream.end()` without waiting for delivery) | 6 of 25: "detrás de un intermediario…" (the intermediary drops the request), "el lugar…", "dos sentencias…", "el pedido que no…", "la red muerta…" and "lo que se pide después…" |
| The place comes back on releasing the connection, without waiting for the retirement           | 6 of 25: "el lugar…" (the pool opens a third one), "detrás de un intermediario…", "dos sentencias…", "el pedido que no…", "la red muerta…" and "lo que se pide después…"         |
| Without the session settings                                                                   | 2 of 25: "la red muerta…" (the session stays with the key taken) and "la sesión…"                                                                                                |
| Without the queue of its own: each statement goes straight to `pg`                             | 1 of 25: "dos sentencias…"                                                                                                                                                       |

The twelve-`insert` measurement fails under none of the four: directly against Postgres the request
arrives even if the connection closes first, and on a healthy network the process exits within
milliseconds. It fails with main's code, which sends no request.

## For the tasks that follow

- **Proposal:** `client_connection_check_interval` in the app's session, so the server cancels a running
  statement whose client left (point 4's open case). Migrations already set it in their transaction (ADR
  0054), continuing without it where unsupported. It needs a test on a supporting system.
- **Proposal:** a single implementation of the cancel request. Today identical code lives in
  `reader-pool.ts` (store, sensitive path) and `pool.ts`. It could live in `@mixto/db` for the store to
  use.
- Installations needing other retirement or session deadlines get `DATABASE_*` variables, with the
  server-mode compose (ADR 0088, "Changes from the review", 1).
- An app transaction that must stay idle over a minute (waiting on something other than the database)
  sets its `idle_in_transaction_session_timeout` with `set local`, and explains why in its ADR.
- Tests needing a database unaware the client left use
  `startStallingProxy(url, { keepServerOpen: true })`; `close()` also cuts those connections.

## Changes from the review (2026-11-24)

A separate pre-merge review (Fable 5.2, high effort), against the thread's Postgres 16 and a real
connection intermediary (PgBouncer 1.26.1 in transaction mode, in its own container). Four serious
findings, all maintenance-level, fixed on the task branch: one substantive, one under the runs rule and
two under the assumptions rule (the PR states what happens if one fails, and that must be what happens).

**What was repeated and matches.**

- The issue's measurement: on main, 12 server processes and 12 rows written on unlocking the table. With
  this code, at most 1 process after each cancel and no rows.
- Same through transaction-mode PgBouncer: twelve cancels, twelve requests logged as
  `successfully sent cancel request`, no rows or warnings.
- **A cancel request does not cancel another client's statement** in that PgBouncer. Two instances
  shared its single database connection. One cancelled 389 statements lasting about their deadline (some
  finishing just before, others just after), while the other ran 1627 short statements: none cancelled.
  The intermediary dropped late requests (`cancel request for idle client`). PgBouncer before 1.18 was
  not measured.
- The gate, main 0e7992a vs head f09a364: green, with the PR's figures and two declarations.
- The four rules broken one at a time go red with the table's figures (6, 6, 2 and 1 of the then 25
  tests; 29 with the review's).

### 1. Serious, fixed: a statement that had already answered with an error went out behind the cut

Point 3 says nothing goes out on the connection after expiry. There was a window where it did. `pg`
answers the database error as soon as it arrives, before `ReadyForQuery`; the database sends the two
separately. The pool handed `pg` its next queued statement right then, and `pg` held it until the
notice. If the connection expired meanwhile, the pool no longer had it queued: it answered with the
deadline error, requested the cancel (finding nothing to cancel) and waited for the answer. When the
notice arrived, `pg` sent the statement, and standalone it was written.

- **Reproduced** with an intermediary holding back the post-error notice: `select 1/0` and a standalone
  `insert` issued together on a lent connection. The `insert`'s deadline expires, it answers with the
  deadline error, and on releasing the notice the row is written.
- It is narrow: a deadline must expire between the two messages with another statement queued behind a
  failed one. Nothing in the app today issues two standalone statements at once on a lent connection.
  But it relies on two things not coinciding, which is exactly what the pool's queue exists to prevent.
  Maintenance-level: the write left behind is complete and the app asked for it.
- **The fix** (`pool.ts`, `leaveWhenReady`): after a statement answered with a database error, the next
  goes out when `pg` reports it is free (`drain`) or the connection ended (`end`). Until then it stays
  in the pool's queue, where expiry fails it without reaching the database. After an error-free answer
  `pg` can already send, and after a non-database error (connection dropped) nothing more goes out: both
  behave as before.
- **Assumed:** `pg` delivers database errors as `DatabaseError`. If a version changed that, the window
  returns and the first test below goes red. Also that a connection failed without a deadline does not
  return to the pool ("What is assumed").
- **Tests** (`pool-cancel.test.ts`, "la fila de una conexión con plazo, cuando la base contesta con un
  error"):
  - "la que espera detrás de una que falló no sale detrás del corte…": without the fix it goes red, the
    row written;
  - "si la conexión se cae antes del aviso de lista, la que espera falla al tiro…": covers the `end`
    path;
  - "varias a la vez dentro de una transacción, y una falla con un error de la base…": a `Promise.all`
    inside `db.transaction` neither hangs nor waits for its deadline, and nothing is written.

### 2. Serious, by the rule of the runs: "the eight new tests go red with main" does not reproduce

This ADR and the logbook said that with main's `pool.ts` and `client.ts` the eight new tests and the
changed one went red. Seven and the changed one do: 8 of 25. "El intermediario de la red muerta no le
pasa el cierre a la base" still passes, as it does not use the pool. The test is fine; the sentence was
wrong. It matches the gate's figure (9 with `reseal.test.ts`'s). Corrected in "Tests" and the logbook.

### 3. Serious, fixed: a cancel request lost in silence left no warning

Under the assumptions rule. The PR and this ADR said that if the cancel request is not delivered,
`db.cancel_failed` is logged, including for "an intermediary that drops the request". The pool counts
the request delivered when the other side closes the socket, all the protocol reveals. An intermediary
closing it without forwarding looks identical.

- **Reproduced** with an intermediary closing the request's socket without forwarding: retirement waited
  for the close deadline and cut the socket, with no warning. The statement continued on the server (one
  extra process the pool does not count) and, standalone, was written on unlocking the table. No warning
  was logged either when the request arrived and the server did not release in time.
- **The fix** (`pool.ts`, `closeAfterCancel`): the warning is also logged when the close deadline
  expires (`the server did not release the connection in time`). That fact is known: the server did not
  release the connection. A request not delivered by its deadline logs both warnings.
- **Test:** "si el intermediario cierra el socket del pedido sin pasarlo, el retiro termina a su plazo y
  queda el aviso". Without the fix it goes red, as does "si el pedido de corte no se puede entregar…",
  which now requires both warnings.
- The `pool.test.ts` and `pool-cancel.test.ts` helpers open the pool without sending this warning to
  test output, as they already did the pool's.

### 4. Serious, fixed in the documents: the session settings in transaction mode

Under the assumptions rule. Behind a transaction-mode intermediary, the settings do not reach every
server connection. Point 4 said each pool connection sets them in its session, and
`docs/installation.md` that the database itself closes within a minute an idle session whose instance
vanished. "What is assumed" mentioned transaction mode without saying what happens there.

- **Measured** with transaction-mode PgBouncer and two single-slot instances, idle deadline 1.5 s. Both
  opening statements hit the same intermediary database connection. With it busy, the other instance's
  request went through a new one: its deadline was `0`, and a transaction idle 4 s there was committed.
- No pool fix is independent of the intermediary's mode: a session setting belongs to the server
  connection, which in transaction mode belongs to nobody. What does apply to every connection is a role
  setting or the intermediary's own timeout, set by whoever installs.
- **The fix**, in documentation: point 4 and "What is assumed" say what happens and what if it fails,
  and `docs/installation.md` says what to set behind a transaction-mode intermediary. **Proposal:**
  serverless startup checks the idle deadline a new connection sees and warns if `0`.

### What was looked at and did not change

- App transactions against the one-minute idle deadline: all `db.transaction` ones and manual connection
  takers (store, migrations, re-encryption) were checked. None waits on anything external between
  statements. The store load reads the slow source between standalone statements, outside the table-swap
  transaction.
- `db.cancel_failed` carries the system message, including the database address and port when the
  request socket fails to connect (`connect ECONNREFUSED …`), as `db.pool_error` already does. No user
  or password.
- `processID` and `secretKey` are read with `Reflect.get` and checked: no `any` or `!`.
- A burst of expired deadlines with undelivered requests holds each slot 7 s more (5 + 2). Waiters get a
  slot within their 10 s deadline; no path leaves a slot unreturned: both retirement steps end by their
  deadline.

## Changes in other ADRs

- [0088](0088-the-database-pool-cuts-what-does-not-answer.md): a dated note at the start; its table, "A
  deadline of its own, which closes the connection" and "What it assumes" now describe current behavior.
