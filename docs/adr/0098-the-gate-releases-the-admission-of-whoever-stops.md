# 0098. The gate automatically releases the admission held by a stalled process

Phase and task: F1

Date: 2026-11-22. Status: in main, not reviewed. Fix (N3, from the review of boundary F1-2). It is test
maintenance: it touches `packages/db/src/test-gate*.ts`, which is not in [the list of sensitive
routes](../templates/sensitive-routes.md). It corrects a sentence of [ADR
0086](0086-connection-cap-for-the-whole-test-run.md) ("Why it does not get stuck"). It follows [ADR
0042](0042-test-deadlines.md) and [ADR 0092](0092-tests-that-do-not-depend-on-machine-speed.md): no new
test depends on how long the machine takes. Anything marked as a proposal was not requested.

## What was happening

ADR 0086 says the gate cannot get stuck because a waiter "holds no places". That was true of places, but
not of **admission**: the first in the line (the one waiting for more than 5 s) takes the admission lock
and keeps it while gathering places. If that process **stops without dying** (`SIGSTOP`, a hung process,
a machine going to sleep, a network cut without closing the connection), the database does not see it as
gone: its connection stays open and so does the admission. Everyone else bounces off admission forever.

The reviewer of boundary F1-2 reproduced it: 70 places taken, a file waiting until it reached the front,
`SIGSTOP` on it, then the 70 released. A real test file never got in and failed when its wait expired
with "another reservation waits first. Holding places: nobody". With all 72 places free, no file of any
thread got in. And the message did not say who held the admission, because `describeHolders` looked only
at the places. If the process **dies**, none of this happens: Postgres releases everything. It is the
same case as another change (the migrations turn) and the first startup: the team's decision of
20-Nov-2026 applies, **cut it off automatically**.

## Decision

**The admission and "first" locks become transaction locks, and the transaction sets
`idle_in_transaction_session_timeout`.** If the holder goes silent, the database closes its connection,
and with it go its locks; the next one gets in. Nobody kills anything and nobody has to respond in time
for this to work.

1. **The turn is a transaction.** Each attempt does `begin`, then
   `set_config('idle_in_transaction_session_timeout', <plazo>, true)` (`true` = only in this
   transaction) and only then asks for admission and, if it is first, the "first" lock
   (`pg_try_advisory_xact_lock`). The deadline exists before there is anything to release.
2. **The places are still session locks**, the same as before (ADR 0086): they belong to the
   reservation's connection and must live as long as the file runs. A session lock taken inside a
   transaction is not released when it ends.
3. **Getting in is a single step: the `commit`.** Once the attempt has its places, it does `commit`:
   that releases admission and "first" and ends the deadline (the local `set_config` disappears), with
   no separate "disable the deadline" step. The reservation only counts as held once the `commit` has
   returned; the connection is left with no deadline (a test checks it:
   `show idle_in_transaction_session_timeout` returns 0). If the database closed it earlier, the
   `commit` fails and nothing stays held.
4. **Whoever loses the turn knows it and rejoins the queue.** An idle connection closed by the database
   emits `error` and `end` (measured with pg 8.23 and Postgres 16: SQLSTATE `25P03`, "terminating
   connection due to idle-in-transaction timeout"); without a listener, that crashes the process. The
   gate's connections have one from creation, and any connection-closed error (`25P03`, class `57` or
   `08`, or an already closed connection) means "I lost the turn": the attempt returns `busy` with the
   reason ("lost the attempt's connection (…): the database released what it had and it goes back to the
   line"), and the `acquireLease` loop asks again. Any other class of error (a bad password, broken SQL)
   is still an error. The returning process keeps its seniority in the queue, so it still reaches the
   front as soon as it can.
5. **The deadline comes from the test configuration.** `GateOptions.stallMs`, which `test-gate-setup.ts`
   reads from `MIXTO_TEST_GATE_STALL_MS` (like `MIXTO_TEST_GATE_WAIT_MS` and
   `MIXTO_TEST_CONNECTION_CAP`). By default, 30 s (`DEFAULT_STALL_MS`). A healthy attempt talks every
   few milliseconds (the first in line, every 40 to 100 ms), so 30 s is a margin of more than 300x. The
   value only changes **how long others wait when someone has stalled**, never whether the result is
   correct (see below). Values that are not integers of at least 1 are rejected.
6. **The message names who holds admission.** When an attempt bounces, the reason passed to `onWait`
   says who holds it and how long it has been silent ("another process holds the admission:
   `mixto-test-gate:<archivo>`, silent for 12.3 s"), and the same for the "first". It is read from
   `pg_locks` and `pg_stat_activity` over the attempt's own connection, so it adds no connections
   against the margin. If it has already been released, it says so. The "waited N s" error adds "Holding
   the admission: …" to "Holding places: …".

### Why a transaction and not `idle_session_timeout`

The alternative was setting `idle_session_timeout` (Postgres 14 or later) on every attempt connection
and turning it off once in. It was discarded for two reasons:

- **Ordering is awkward.** Turning it off needs a separate step, and the order matters: turning it off
  while still holding admission leaves a window with admission and no deadline (the same problem again),
  and releasing admission first forces you to reason about what happens in between. With `commit`,
  releasing and removing the deadline are one operation.
- **It is the team's decision.** "`idle_in_transaction_session_timeout` only on the transaction that
  migrates": the same mechanism and the same form. It has existed since Postgres 9.6 and requires no
  newer version.

### What was measured with a real test file

The issue's reproduction with the default namespace and cap: 70 places taken by one process, a `vitest`
run of one file that reaches the front of the queue and is stopped with `SIGSTOP` (it and its child
processes), the 70 are released, and another file requests its reservation with its normal
configuration.

| Stopped process's deadline (`MIXTO_TEST_GATE_STALL_MS`) | Requester's wait | Got in at | The stopped process             |
| ------------------------------------------------------- | ---------------- | --------- | ------------------------------- |
| 3 s                                                     | 20 s             | 3 s       | still stopped, nobody killed it |
| factory (30 s)                                          | 90 s             | 31 s      | still stopped, nobody killed it |

Two things this leaves written:

- **The stopped process's deadline governs, not the requester's.** Each process sets its own
  transaction's: changing the variable only in the waiting file shortens nothing.
- **The wait has to be longer than the deadline.** `MIXTO_TEST_GATE_WAIT_MS` below
  `MIXTO_TEST_GATE_STALL_MS` makes a file give up before the database releases admission (the reviewer's
  reproduction, with the wait lowered to 20 s, needs a deadline under 20 s in the process that stops).
  The default wait is 15 minutes.

With the machine loaded (16 CPU processes added on purpose, within the turn) the four new tests passed
15 of 15 rounds.

### What it assumes, and what happens if it fails

- **It assumes the admission holder talks often.** If a live but slow process (loaded machine) stays
  silent longer than `stallMs`, the database takes admission away. Nothing is lost in a harmful way: its
  next query fails, it notices (point 4), does not count the reservation as held and rejoins the queue.
  **It does not run more or fewer tests**, because the file only starts when the `commit` returns. The
  cost is one trip through the queue.
- **It never lets in more than the gate allows.** Places are session locks: there is no way to hold them
  without holding the connection. Admission only serves to stop two processes from getting half in each
  other's way, and if the database takes it from one, that one's place locks go with its connection;
  there is no state where two processes both believe they hold the same places.
- **A process that stops right after the `commit`** already has a reservation: it holds places but not
  admission. That is the case below, not this one.
- **If the server does not have the deadline** (any Postgres since 9.6 has it) the `set_config` gives an
  error, which is visible, not a deadline silently ignored.

## Tests

In `packages/db/src/test-gate.test.ts`, against the test Postgres and with a real child process
(`test-gate-fixture.ts`, now with the line and deadline options, and which reports through its output
each time it does not get in and when it does). They wait for events, not durations: the database says
who holds admission (`pg_locks`), the system says the child is stopped (`ps`, state `T`), and the
child's output says what happened. Each one's 60 s deadline is its cap, not what it measures; the
admission deadline is 500 ms and the test passes just the same on a slow machine, because a process that
loses the turn for being slow rejoins the queue.

- **The issue's reproduction.** A child reaches the front of the queue while another owner holds all the
  places, and is stopped with `SIGSTOP` while holding admission and "first". All the places are released
  and another file asks for the whole cap: **it gets in without anyone killing the stopped one** (which
  is still alive and never said "done"). It fails with the previous code: the waiter ends with "another
  reservation waits first" after the 45 s of its `waitMs`.
- **The stopped one wakes (`SIGCONT`).** It learns it lost the connection, says so, rejoins the queue
  and **does not get in** while the other holds the places (there are never more than the cap); when
  they are released, it gets in with a real reservation.
- **The message.** With a live process first in line, `onWait`'s reason and the final error carry its
  name; and the error says "nobody" once it has released it.
- **A malformed deadline** (0, 1.5, negative) is rejected with its reason.

## What it does not cover

- **A stopped process that already holds places** (a test file inside, with its reservation) keeps
  holding them. A reservation's connection sits idle for the whole file, so no idle deadline can be set
  on it without cutting healthy files; a stalled file's places are returned when the process dies or its
  connection closes. It takes away places, not admission: others keep getting in while places remain,
  though the largest reservation would have to wait. It remains open.
- **Another change and the first startup** are the same case with a different turn and are not fixed
  here: another change touches `packages/db/src/migrate*` (sensitive route). The mechanism above works
  for them as is: `begin`,
  `set_config('idle_in_transaction_session_timeout', <plazo largo de la configuración>, true)` and the
  lock taken inside as `pg_try_advisory_xact_lock` or `pg_advisory_xact_lock`, plus its `SIGSTOP` test.
  There the deadline is in minutes, because the migrating transaction does go quiet between statements
  while other work happens.

## For the tasks that follow

- A lock that someone might hold while silent (a stopped process) should be a transaction lock with a
  local `idle_in_transaction_session_timeout`, and a connection closed by the database is treated as "I
  lost the turn", not as an error. A client-side deadline or killing processes does not fix it: that
  depends on the stopped one.
- New gate connections are created with `newGateClient`, which already attaches the `error` listener. An
  idle `pg` connection without a listener crashes the process when the database closes it.
- Anyone changing `DEFAULT_STALL_MS` must keep the reasoning: it has to be much longer than a healthy
  attempt's silences (tens of milliseconds, plus however long a loaded machine takes to wake it).
- Whoever handles the other changes can copy `beginTurn` and `lostTurn` from `test-gate.ts`.
