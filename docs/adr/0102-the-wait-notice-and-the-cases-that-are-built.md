# 0102. The wait warning and the cases that are built

Date: 2026-11-22. Status: in main, not reviewed. Fix (N2, what another change left
open). It is maintenance of the tests: it touches `packages/db/src/test-gate*.ts`, which is not in
[the list of sensitive routes](../templates/sensitive-routes.md). It completes
[ADR 0098](0098-the-gate-releases-the-admission-of-whoever-stops.md) (which still holds) and
follows [ADR 0042](0042-test-deadlines.md) and
[ADR 0092](0092-tests-that-do-not-depend-on-machine-speed.md): no new test depends
on how long the machine takes. What is marked as a proposal was not asked for.

## What was happening

1. In a real run, `test-gate-setup.ts` did not pass `onWait`: whoever waited at the gate said
   nothing until the final error, after 15 minutes. Whoever watches the terminal did not know whether the file
   was waiting, for whom or since when.
2. The tests of a stopped process set up their case by waiting for a fact (the child holds the admission)
   and stopping it, and took as set up what they had not looked at: if the machine froze the child longer
   than the deadline right at that instant, the database took the admission away before the `SIGSTOP`, the case
   was left empty and the test could pass without having tested anything.
3. A stopped process that already holds places (a test file inside) keeps holding them and
   nothing makes it visible.

## Decision

### 1. The warning while waiting

`test-gate-notice.ts` (new). `waitNotifier` receives each attempt that did not get in (`onWait`) and writes
**a warning** that names the file, how long it has been waiting, the reason, **who holds the places**
(with how long their connection has been silent) and **who holds the admission**. It is not a log:

- the first comes out as soon as the file starts waiting;
- the following ones space out twice as much each time: 30 s, 60 s, 120 s… up to 5 minutes
  (`DEFAULT_NOTICE_MS`, `MAX_NOTICE_MS`). In the factory wait of 15 minutes 6 warnings come out per
  file. The first is changed with `MIXTO_TEST_GATE_NOTICE_MS` (proposal);
- only one at a time comes out per file: if reading who holds what takes longer than the spacing, they do not pile up.

`acquireLeaseWithNotices` sets the warning and it is what **each test file** calls
(`test-gate-setup.ts`, through the error output) and the child process of the gate tests
(through its output): what a test sees is what a real run sees. Reading who holds what
(`describeGateHolders`, which the final error already used) opens a connection of the gate for a few
milliseconds, like each attempt: it comes out of the margin, not of the cap. If it cannot be read, the warning comes out
all the same with "could not be read".

The clock and the output come in as parameters, so the test of the rule (one on starting, none
in between, double afterwards, the cap) runs with a fake clock and does not depend on the machine.

### 2. The cases that are set up

Each test that stops a process (`stoppedHead`) **checks, after stopping it**, that the case
is what it says it is (`unarmedReason`): the child holds the admission **and** the "first" (the database says so,
`pg_locks`), has not got in yet, and whoever fills the cap still holds their places. It is looked at after the
`SIGSTOP` and not before: a stopped child cannot lose anything by itself, so what the database
shows then is what it had on stopping.

- If the database took the admission away before the `SIGSTOP` (the machine froze it longer than the deadline), it
  wakes it (`SIGCONT`) and sets it up again, up to 5 times. Each round is checked.
- If it does not get set up, the test **fails** with "el caso no se armó: …" and the reason (what was missing and who had
  it). It never passes empty.
- Waiting for the setup no longer depends on the test's deadline: `untilArmed` waits for a fact and, after
  50 s (`ARM_LIMIT_MS`), gives up with its reason instead of using up the 60 s of the test with an unexplained "timed
  out". That limit measures nothing: it only decides when a test that cannot be set up
  fails with words. On a machine that takes more than 50 s to start a process the test fails
  saying so; it never passes without having tested.
- There are tests of the tests: a child that never gets to the front makes `stoppedHead` fail with the
  reason, and `unarmedReason` says which of the three things was missing. Breaking on purpose each step of the
  setup makes its test fail (see "What was measured").

### 3. The stopped process that already holds places: there is no robust way out, and it remains open

What was studied:

- **A silence deadline on the reservation** (`idle_session_timeout` or
  `idle_in_transaction_session_timeout`): the connection of a reservation is silent the whole file,
  because the file runs elsewhere in the process. A deadline would cut healthy files. Discarded.
- **That the places of a dead process release themselves:** it already happens (Postgres session locks,
  ADR 0053). It does not serve for the stopped one: it is still alive, and the operating system still answers for it
  to the network, so not even the connection's `tcp_keepalives_*` sees it down.
- **A heartbeat from a separate thread** (a `worker_thread` with its connection owning the places, which
  `SIGSTOP` stops along with the whole process, but a CPU-busy file does not): it would tell the
  stopped from the busy. But it forces moving the reservation's connection to another thread, adding a
  connection per file (the cap was computed with one), and deciding what happens with a file that
  wakes up without places halfway through a test. It is a redesign of the reservation, not a fix, and by
  the repo's rule (the robust solution, not the patch) it is not delivered halfway here.

What is done is that it **is seen**: the warning and the final error say which places each process holds
and how long its connection has been silent (`mixto-test-gate:<archivo>: 4 (sin hablar hace 312,0 s)`).
Watch the reading: a healthy reservation is also silent, so the figure says who it is about and
since when, **not** whether it is stopped; whoever sees a file with places and 40 minutes of silence can
look at its process (`ps`, state `T`). It remains open in the PR.

## What it assumes, and what happens if it fails

- **It assumes that whoever waits can open a short connection to read who holds what.** If there is no
  room on the server, the warning says "could not be read" and comes out all the same: it does not hang or add connections.
- **It assumes that the warning does not enter what is measured** (a file's error output). If the output is
  closed, `console.error` does not bring the file down: the wait goes on.
- **It assumes that the stopped child, seen after the `SIGSTOP`, keeps what the database says it has.**
  If the database takes it away just between the `SIGSTOP` and the read (the machine froze whoever tests
  longer than the deadline), the case comes apart, is set up again and, if it cannot be in 5 rounds, fails
  saying why. It never passes empty.
- Nothing of this loses or corrupts data: they are tests and messages.

## For the tasks that follow

- A wait that can last warns through `acquireLeaseWithNotices` or through `waitNotifier` (with the clock
  and the output as parameters, to test the rule without waiting), not with a loose `console`.
- A test that sets up a case with a stopped process checks that the case was set up **before**
  checking the rest, with a written reason, and gives up with a reason and not with the test's deadline.
- The stopped process that already holds places remains open. Whoever takes it up starts from the third point:
  the way out is moving the reservation to a connection a separate thread keeps alive, and it is a redesign.
