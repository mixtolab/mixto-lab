# 0102. The waiting notice and test cases that are verified as set up

Phase and task: F1

Date: 2026-11-22. Status: in main, not reviewed. Fix (N2, what another change left open). It is test
maintenance: it touches `packages/db/src/test-gate*.ts`, which is not in [the list of sensitive
routes](../templates/sensitive-routes.md). It completes [ADR
0098](0098-the-gate-releases-the-admission-of-whoever-stops.md) (which still holds) and follows [ADR
0042](0042-test-deadlines.md) and [ADR 0092](0092-tests-that-do-not-depend-on-machine-speed.md): no new
test depends on how long the machine takes. Anything marked as a proposal was not requested.

## What was happening

1. In a real run, `test-gate-setup.ts` did not pass `onWait`: a file waiting at the gate said nothing
   until the final error, 15 minutes later. Whoever watched the terminal could not tell whether it was
   waiting, on whom or for how long.
2. The stopped-process tests set up their case by waiting for an event (the child holds admission) and
   stopping it, and assumed it was set up without checking: if the machine froze the child longer than
   the deadline at just that moment, the database took admission away before the `SIGSTOP`, the case was
   empty and the test could pass without testing anything.
3. A stopped process that already holds places (a test file that got in) keeps them and nothing makes it
   visible.

## Decision

### 1. The notice while waiting

`test-gate-notice.ts` (new). `waitNotifier` receives each attempt that did not get in (`onWait`) and
writes **a notice** naming the file, how long it has been waiting, the reason, **who holds the places**
(with how long their connection has been silent) and **who holds admission**. It is not a log:

- the first is printed as soon as the file starts waiting;
- later ones are spaced twice as far apart each time: 30 s, 60 s, 120 s… up to 5 minutes
  (`DEFAULT_NOTICE_MS`, `MAX_NOTICE_MS`). The default 15-minute wait produces 6 notices per file. The
  first interval is set with `MIXTO_TEST_GATE_NOTICE_MS` (proposal);
- only one is printed at a time per file: if reading who holds what takes longer than the interval, they
  do not pile up.

`acquireLeaseWithNotices` wires up the notice, and it is what **each test file** calls
(`test-gate-setup.ts`, via stderr) as well as the gate tests' child process (via stdout): what a test
sees is what a real run sees. Reading who holds what (`describeGateHolders`, which the final error
already used) opens a gate connection for a few milliseconds, like each attempt: it counts against the
margin, not the cap. If it cannot be read, the notice still appears with "could not be read".

The clock and output are parameters, so the rule's test (one at the start, none in between, doubling
afterwards, the cap) runs with a fake clock and does not depend on the machine.

### 2. Verifying that test cases are set up

Each test that stops a process (`stoppedHead`) **checks, after stopping it**, that the case is what it
claims to be (`unarmedReason`): the child holds admission **and** "first" (per the database,
`pg_locks`), has not got in yet, and whoever fills the cap still holds their places. The check happens
after the `SIGSTOP`, not before: a stopped child cannot lose anything by itself, so what the database
shows then is what it held when stopped.

- If the database took admission away before the `SIGSTOP` (the machine froze it longer than the
  deadline), it resumes it (`SIGCONT`) and sets the case up again, up to 5 times. Each round is checked.
- If it cannot be set up, the test **fails** with "el caso no se armó: …" and the reason (what was
  missing and who had it). It never passes vacuously.
- Waiting for setup no longer depends on the test's deadline: `untilArmed` waits for an event and, after
  50 s (`ARM_LIMIT_MS`), gives up with its reason instead of burning the test's 60 s on an unexplained
  "timed out". That limit measures nothing: it only decides when a case that cannot be set up fails with
  an explanation. On a machine that takes more than 50 s to start a process, the test fails and says so;
  it never passes without having tested.
- There are tests of the tests: a child that never reaches the front makes `stoppedHead` fail with the
  reason, and `unarmedReason` says which of the three things was missing. Breaking on purpose each step
  of the setup makes its test fail (see "What was measured").

### 3. A stopped process that already holds places: there is no robust solution, so it stays open

What was considered:

- **A silence deadline on the reservation** (`idle_session_timeout` or
  `idle_in_transaction_session_timeout`): a reservation's connection is silent for the whole file,
  because the file runs elsewhere in the process. A deadline would cut healthy files. Discarded.
- **Having a dead process's places released automatically:** that already happens (Postgres session
  locks, ADR 0053). It does not help with a stopped one: it is still alive, and the operating system
  still answers for it on the network, so not even the connection's `tcp_keepalives_*` sees it as gone.
- **A heartbeat from a separate thread** (a `worker_thread` whose connection owns the places, which
  `SIGSTOP` stops along with the whole process, but a CPU-busy file does not): it would tell stopped
  from busy. But it forces moving the reservation's connection to another thread, adding a connection
  per file (the cap assumed one), and deciding what happens to a file that wakes up without places
  halfway through a test. It is a redesign of the reservation, not a fix, and by the repo's rule (the
  robust solution, not the patch) it is not delivered half-done here.

What is done is that it is **made visible**: the notice and the final error say which places each
process holds and how long its connection has been silent
(`mixto-test-gate:<archivo>: 4 (sin hablar hace 312,0 s)`). Read it carefully: a healthy reservation is
also silent, so the figure says who and since when, **not** whether it is stopped; anyone seeing a file
holding places and silent for 40 minutes can check its process (`ps`, state `T`). It remains open in the
PR.

## What it assumes, and what happens if it fails

- **It assumes a waiter can open a brief connection to read who holds what.** If the server has no room,
  the notice says "could not be read" and still appears: it neither hangs nor adds connections.
- **It assumes the notice does not affect what is measured** (a file's stderr). If stderr is closed,
  `console.error` does not crash the file: the wait goes on.
- **It assumes the stopped child, checked after the `SIGSTOP`, keeps what the database says it has.** If
  the database takes it away between the `SIGSTOP` and the read (the machine froze the tester longer
  than the deadline), the case falls apart, is set up again and, if it cannot be set up in 5 rounds,
  fails saying why. It never passes vacuously.
- None of this can lose or corrupt data: it is tests and messages.

## For the tasks that follow

- A potentially long wait reports through `acquireLeaseWithNotices` or `waitNotifier` (with the clock
  and output as parameters, so the rule can be tested without waiting), not with a stray `console` call.
- A test that sets up a stopped-process case checks that it was set up **before** checking anything
  else, with a written reason, and gives up with that reason rather than on the test's deadline.
- The stopped process already holding places remains open. Whoever takes it up should start from the
  third point: the solution is to move the reservation to a connection kept alive by a separate thread,
  and it is a redesign.
