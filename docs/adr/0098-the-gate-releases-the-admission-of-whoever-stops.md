# 0098. The gate releases the admission of whoever stops, by itself

Date: 2026-11-22. Status: in main, not reviewed. Fix (N3, from the review of
boundary F1-2). It is maintenance of the tests: it touches `packages/db/src/test-gate*.ts`, which is not in
[the list of sensitive routes](../templates/sensitive-routes.md). It corrects a sentence of
[ADR 0086](0086-connection-cap-for-the-whole-test-run.md) ("Why it does not get stuck").
It follows [ADR 0042](0042-test-deadlines.md) and
[ADR 0092](0092-tests-that-do-not-depend-on-machine-speed.md): no new test depends
on how long the machine takes. What is marked as a proposal was not asked for.

## What was happening

ADR 0086 says the gate cannot get stuck because whoever waits "holds no places".
That was true of the places, but not of the **admission**: the first in the line (the one waiting for
more than 5 s) takes the admission lock and keeps it while gathering places. If that process
**stops without dying** (`SIGSTOP`, a hung process, a machine that goes to sleep, a network cut
without closing the connection), the database does not see it down: its connection stays open and with it the admission.
All the others bounce at the admission forever.

The reviewer of boundary F1-2 reproduced it: 70 places taken, a file waiting until it got to the
front, `SIGSTOP` on it and release the 70. A real test file did not get in and failed on
meeting its wait with "another reservation waits first. Holding places: nobody". With all 72 places
free, no file of any thread got in. And the message did not say who held the admission, because
`describeHolders` looked only at the places. If the process **dies**, none of this happens: Postgres
releases everything. It is the same case as another change (the migrations turn) and that of the first startup: the team's decision of 20-Nov-2026 holds, **cut it by itself**.

## Decision

**The admission and the "first" become transaction locks, and the transaction carries
`idle_in_transaction_session_timeout`.** If whoever holds them stops talking, the database closes its
connection, and with the connection its locks go; the next one gets in. Nobody kills anything and nobody has
to give an answer in time for this to work.

1. **The turn is a transaction.** Each attempt does `begin`, then
   `set_config('idle_in_transaction_session_timeout', <plazo>, true)` (`true` = only in this
   transaction) and only then asks for the admission and, if it is the first, the "first"
   (`pg_try_advisory_xact_lock`). The deadline exists before there is anything to release.
2. **The places are still session locks**, the same as before (ADR 0086): they belong to the
   reservation's connection and must live as long as the file lives. A session lock taken inside
   a transaction is not released when it ends.
3. **Getting in is a single step: the `commit`.** Once the attempt has its places, it does `commit`:
   that releases the admission and the "first" and ends the deadline (the local `set_config` disappears), without a
   separate "turn off the deadline" step. The reservation is only taken as held when the `commit` responded;
   the connection is left without any deadline (a test looks at it: `show idle_in_transaction_session_timeout`
   gives 0). If the database closed it earlier, the `commit` fails and nothing is left taken.
4. **Whoever loses the turn knows it and goes back to the line.** An idle connection the database closes
   emits `error` and `end` (measured with pg 8.23 and Postgres 16: SQLSTATE `25P03`, "terminating connection
   due to idle-in-transaction timeout"); without a listener, that brings the process down. The gate's
   connections have one from when they are created, and any error that is the connection closed (`25P03`,
   class `57` or `08`, or the connection already closed) is "I lost the turn": the attempt returns
   `busy` with the reason ("lost the attempt's connection (…): the database released what it had and it goes back to the
   line"), and the loop of `acquireLease` asks again. An error of another class (a bad key, a broken
   SQL) is still an error. The one that comes back keeps its seniority in the line, so it keeps
   getting to the front as soon as it can.
5. **The deadline comes from the test configuration.** `GateOptions.stallMs`, which
   `test-gate-setup.ts` reads from `MIXTO_TEST_GATE_STALL_MS` (like `MIXTO_TEST_GATE_WAIT_MS` and
   `MIXTO_TEST_CONNECTION_CAP`). By default, 30 s (`DEFAULT_STALL_MS`). A healthy attempt talks every
   few milliseconds (the first in the line, every 40 to 100 ms), so 30 s give a margin of more
   than 300 times. The value only changes **how long the rest wait when someone stopped**, never whether
   the result is correct (see below). A value that is not an integer from 1 up is rejected.
6. **The message names who holds the admission.** When an attempt bounces, the reason
   `onWait` receives says who holds it and how long it has been silent ("another process holds the admission:
   `mixto-test-gate:<archivo>`, silent for 12.3 s"), and the same for the "first". It is read from
   `pg_locks` and `pg_stat_activity` with the attempt's own connection, so it adds no connections to the
   margin. If it already released it, it says so. The "waited N s" error adds "Holding the admission: …" to "Holding
   places: …".

### Why a transaction and not `idle_session_timeout`

The alternative was setting `idle_session_timeout` (Postgres 14 or later) on every attempt connection and
turning it off on getting in. It was discarded for two reasons:

- **It orders badly.** To turn it off a separate step is needed, and the order matters: turning it off with the
  admission still taken leaves a window with admission and without a deadline (the same problem again), and
  releasing the admission first forces thinking about what happens in between. With the `commit`, releasing and removing
  the deadline are the same operation.
- **It is the team's decision.** "`idle_in_transaction_session_timeout` only on the transaction that
  migrates": the same mechanism and the same form. It exists since Postgres 9.6 and requires no new
  version.

### What was measured with a real test file

The issue's reproduction with the factory space and cap: 70 places taken by one process,
a `vitest` of a file that gets to the front of the line and stops with `SIGSTOP` (it and its
child processes), the 70 are released, and another file asks for its reservation with its normal configuration.

| Deadline of the stopped one (`MIXTO_TEST_GATE_STALL_MS`) | Wait of the asker | Got in at | The stopped one                 |
| -------------------------------------------------------- | ----------------- | --------- | ------------------------------- |
| 3 s                                                      | 20 s              | 3 s       | still stopped, nobody killed it |
| factory (30 s)                                           | 90 s              | 31 s      | still stopped, nobody killed it |

Two things this leaves written:

- **The stopped process's deadline rules, not the asker's.** Each process sets that of its own
  transaction: changing the variable only in the waiting file shortens nothing.
- **The wait has to be longer than the deadline.** `MIXTO_TEST_GATE_WAIT_MS` below
  `MIXTO_TEST_GATE_STALL_MS` makes a file give up before the database releases the admission (the
  reviewer's reproduction, with the wait lowered to 20 s, needs a deadline under 20 s in the process
  that stops). The factory wait is 15 minutes.

With the machine loaded (16 CPU processes on purpose, inside the turn) the four new tests
passed 15 of 15 rounds.

### What it assumes, and what happens if it fails

- **It assumes that whoever holds the admission talks often.** If a live but slow process (the machine
  loaded) stays more than `stallMs` without talking, the database takes the admission away. It loses nothing in
  bad ways: its next query fails, it detects it (point 4), does not take the reservation as held and
  goes back to the line. **It does not run more or fewer tests**, because the file only starts when the
  `commit` responds. What it costs is a round of the line.
- **It never lets in more than the gate allows.** The places are session locks: there is no
  way to hold them without holding the connection. The admission only serves so that two processes do not
  half get in each other's way, and if the database takes it from one, its places' locks go with its
  connection; there is no state where two processes believe they hold the same places.
- **A process that stops just between the `commit` and what follows** is already a reservation: it has
  places and no admission. That is the case below, not this one.
- **If the server does not have the deadline** (any Postgres since 9.6 has it) the `set_config` gives an
  error, and it is a visible error, not a deadline silently not met.

## Tests

In `packages/db/src/test-gate.test.ts`, against the test Postgres and with a real child process
(`test-gate-fixture.ts`, now with the line and deadline options, and which reports through its output each
time it does not get in and when it does). They wait for facts, not times: the database says who holds the admission
(`pg_locks`), the system says the child is stopped (`ps`, state `T`), and the child's output
says what happened. The 60 s deadline of each is its cap, not what they measure; that of the admission is
500 ms and the test passes the same on a slow machine, because whoever loses the turn for being slow goes back to
the line.

- **The issue's reproduction.** A child gets to the front of the line with another owner of all the
  places and is stopped with `SIGSTOP` holding the admission and the "first". All the
  places are released and another file asks for the whole cap: **it gets in without anyone killing the stopped one** (which is still
  alive, without having said "done"). It fails with the previous code: the waiter ends with "another
  reservation waits first" at 45 s of its `waitMs`.
- **The stopped one wakes (`SIGCONT`).** It learns that it lost the connection, says so,
  goes back to the line and **does not get in** while the other holds the places (there are never more than the cap); when
  they are released, it gets in with a real reservation.
- **The message.** With a live first in the line, the reason of `onWait` and the final error carry its
  name; and the error says "nobody" when it has already released it.
- **The badly written deadline** (0, 1.5, negative) is rejected with its reason.

## What it does not cover

- **A stopped process that already holds places** (a test file inside, with its reservation)
  keeps holding them. A reservation's connection is idle the whole file, so a silence deadline
  cannot be set on it without cutting healthy files; the places of a file that stops
  come back when the process dies or when its connection closes. It takes away places, not the admission: the
  others keep getting in while there are some, and the largest reservation would wait. It remains open.
- **Another change and the first startup** are the same case with another turn and are not fixed here: another
  change touches `packages/db/src/migrate*` (sensitive route). The mechanism above serves them as is:
  `begin`, `set_config('idle_in_transaction_session_timeout', <plazo largo de la configuración>,
  true)` and the lock as `pg_try_advisory_xact_lock` or `pg_advisory_xact_lock` inside, and its test
  with `SIGSTOP`. There the deadline is in minutes, because the transaction that migrates does go silent between
  statements while something else works.

## For the tasks that follow

- A lock someone may hold without talking (a stopped process) goes as a transaction lock with
  local `idle_in_transaction_session_timeout`, and a connection the database closes is treated as
  "I lost the turn", not as an error. It is not fixed with a client-side deadline or by killing
  processes: that depends on the one who is stopped.
- A new connection of the gate is created with `newGateClient`, which already brings the `error` listener.
  An idle `pg` connection without a listener brings the process down when the database closes it.
- Whoever changes `DEFAULT_STALL_MS` keeps the calculation: it has to be much greater than what a healthy
  attempt stays silent (tens of milliseconds, plus what a loaded machine takes to wake it).
- Whoever solves other changes can copy `beginTurn` and `lostTurn` from `test-gate.ts`.
