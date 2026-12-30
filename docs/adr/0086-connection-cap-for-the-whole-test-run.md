# 0086. A connection cap for the whole test run

Phase and task: F1

Date: 2026-11-21. Status: accepted, reviewed (boundary F1-2). Fix (N3). It is maintenance of the
tests: it does not touch `packages/platform/src/materialization/` or any sensitive route. It extends
[ADR 0045](0045-shared-connection-cap-for-the-store-and-tests.md) ("How the run's cap is
shared out", there). Anything marked as a proposal was not requested.

## What was happening

`pnpm test` runs all packages at once against the same test Postgres, and the factory
server gives 97 connections to clients (`max_connections` 100, 3 reserved for the superuser). ADR
0045 and another change (ADR 0080) bounded each package separately (`maxWorkers: 4`, the store that
opens just what is needed). None bounded the sum.

Measured with `TURBO_FORCE=true pnpm test`, the factory Postgres (`max_connections` 100) and a
watcher that rebuilds the peak from the **server's log** (`log_connections` and
`log_disconnections`, with `scripts/connection-peak.mjs`): it counts each entry and each exit, so
it does not depend on looking at the right moment. It was checked against a sampling of `pg_stat_activity`
every 20 ms, which gave the same minus the watcher's own connection (which the log does count).
Runs of `main`, one after another (run 1, on aa43d83; the others, on a867d0a):

| Run                      | Peak | Who put it there, at the peak                                    |
| ------------------------ | ---- | ---------------------------------------------------------------- |
| 1                        | 71   | 34 unnamed pools, 23 of the store's read pool, 11 of owners      |
| 2                        | 86   | 43 unnamed pools, 26 of the read pool, 12 of owners              |
| 3                        | 91   | 46 unnamed pools, 31 of the read pool, 11 of owners              |
| 4, with 14 CPU processes | 84   | (load put on purpose, besides the rest that runs on the machine) |

The "unnamed pools" are the pool of each test database (`createDatabase`, `poolMax 4`), those of the
connector tests and those of the app; the "owners" are each process's connection with its locks
(ADR 0053). One test database got to have 21 connections at once. The peak got to within 6 of the 97,
and any PR that added tests with connections could go over: the red fell on others' tests, with
"ran out of a resource" on connecting. It is not robust: it works only if not too many come together at
once.

## Decision

**A semaphore of 72 places in the test Postgres itself, with one reservation per test file.**
It is guaranteed by something shared by all processes (Postgres's session locks), not by the
per-package sharing or by tests taking little. It lives in `packages/db/src/test-gate*.ts`.

1. **The places are session locks** (`pg_try_advisory_lock`, a key space of its own that
   comes from a name, ADR 0067). 72 locks are 72 places. Whoever has a lock has it
   while their connection lives: if the process dies, Postgres releases it by itself (without process number or
   deadline, like ADR 0053).
2. **Each test file asks for its whole reservation before starting** (`setupFiles` of each
   package's Vitest configuration, `test-gate-setup.ts`), all or nothing, and asks for nothing more
   until finishing. The reservation is the file's maximum of connections plus one: that of its own
   reservation connection, which is the one that holds the locks. Waiting happens before the file
   starts, so it does not fall inside any test deadline (neither the 5 s, nor the 30 s of
   `hookTimeout`, nor the 10 s of a pool's connection): checked with Vitest 5.1.
3. **One gets in at a time.** An admission lock lets only one process look at and take places at once.
   Without it, two processes could each take half of what they need and release it.
4. **Whoever waits has no connection open.** Each attempt opens a connection, looks, and if there are no
   places it closes it and sleeps (from 0.1 to 0.8 s, at random, growing). Waiting does not add connections
   nobody counts. An attempt lasts milliseconds.
5. **Each file counts its connections** (`test-gate-count.ts`): `pg.Client`'s `connect`, through
   which all of the process's pass (`pg.Pool` pools, `createDatabase`, the store's read
   pool, loose clients; there is a single version of `pg` in the repo). A file that opens one more
   than it reserved receives **a visible error that names the file**, with what has to be done.
   It does not wait for new places halfway. The only thing it waits for is its own: a connection of its
   that it already closed and whose `end` has not yet arrived (a pool that closes one and opens another), up to 1.5 s.
6. **Releasing waits for the server** (ADR 0045: "the place is kept until the closing finishes"). When
   the file finishes, the reservation saves the server processes it opened and is released when they
   are no longer in `pg_stat_activity` (up to 3 s). If the process dies, there is no one to wait: the
   server picks everything up almost at once.
7. **How much each file reserves** is declared outside the test files, in the
   package's `vitest.config.ts`: `...connectionGate({ default: 8, files: { ruta: n } })`. Default
   value 8 (common files reach 5, some 7). Those that need more are in the
   configuration, with what was measured.

### How the cap is shared out

The cap covers **the whole run**: 72 places per test Postgres, not divided by package. They are taken
per file, in arrival order. 25 of the 97 client connections are left outside the cap, the **margin**:
the attempts of whoever waits (milliseconds), the watcher of a measurement and any `psql` by hand. The
gate refuses to start if the cap and the minimum margin (8) do not fit within the server's
`max_connections`. Two runs at once against the same server share the semaphore; against two servers
they do not interfere.

### Why it does not deadlock

> **Correction (ADR 0098).** This held for the places, not for admission: a head of the
> line that stalled without dying kept admission and locked everyone out. Since
> [ADR 0098](0098-the-gate-releases-the-admission-of-whoever-stops.md) admission belongs to a
> transaction with a deadline and the database releases it by itself.

A deadlock needs several parties each holding places and waiting for another's. Here whoever waits holds
none: the attempt is all or nothing and, if it does not get in, it releases what it touched and leaves.
Whoever is inside never asks for more (a file that tries fails, naming itself). So those waiting depend
only on those inside, and those inside finish without waiting for anyone: that is why the wait always
ends, as long as no reservation is larger than the cap (such a one is rejected immediately).
One-at-a-time admission also prevents two attempts from each getting half and blocking each other. **So
that a large one is not starved.** With random attempts alone, the small reservations that keep arriving
take places as soon as they are released, and a large one never gets in (measured: `legacy`, which
reserves 41, waited 316 s with the machine loaded). So a reservation that has been waiting more than 5 s
moves to the front of the line: it takes the "first" lock (held by only one at a time) and **keeps
admission** while it gathers places. The others bounce at admission, nothing new takes what is being
released, and the large one gets in when those already inside finish. It does not deadlock either: the
first one waits only for processes that wait for no one, and holds no places (it releases what it
touches if it is not enough). It is the only wait with a connection open, and it is one at a time (it
counts in the margin). Tested with eight small reservations asking nonstop and a large one the size of
the whole cap: without the line, the large one does not get in within 8 s; with it, it gets in.

### What happens when something goes wrong

- **A process dies** (a test crashes, a `kill -9`, the machine): its reservation connection drops and
  the places come back by themselves. Tested with a child process killed with `SIGKILL` while another
  waits.
- **The reservation connection is lost without the process dying** (a network cut): the file cannot open
  more connections and says so. It never goes on unaware that its places are no longer its own.
- **The server is smaller** than the cap plus the margin: an error on startup, with the reason. The cap
  can be lowered with `MIXTO_TEST_CONNECTION_CAP`.
- **A file without a reservation** (a package with a database whose configuration does not hook the
  gate) fails on its first connection, with the reason: it cannot slip through uncounted.

### What the gate does not see (stated, not hidden)

- **A test's child processes** (the migrations test that launches a process that migrates, that of the
  reset link command, those of the cleanup, which launch processes with their own database) open
  connections outside the test process's `pg`. They are not counted; **they are covered by the
  reservation of the file that launches them**, which declares what they open (migrations: 10, the
  cleanup: 16, the reset link: 10). If a child opens more than expected there is no error: the excess
  falls within the margin. No data is ever lost.
- **The attempts of whoever waits** (one connection per attempt, milliseconds). With one attempt per
  waiting file, they never came near the margin; if they ever filled it, what fails is the attempt ("too
  many connections" error: treated as "wait", not as a failure), but a connection of a file already
  inside could also fail. That is this design's assumption and its price: a red test through no fault of
  its own, never lost data.
- **Connections from outside the run**: the watcher, a `psql` by hand, the end-to-end walks (Playwright,
  which use the server of their port) and the CI control. They fall within the margin.
- **The processes the server starts on its own** (autovacuum, replication) do not count against the
  client `max_connections`.

## What was measured, with the gate

The same watcher and the same script, on the final commit of this branch (merged with `main`),
`TURBO_FORCE=true pnpm test --continue` (without `--continue` turbo stops the other packages at the
first red and the peak is not that of the whole run), factory `max_connections`, cap 72:

| Run                                 | Peak | Result                                                          | Time  |
| ----------------------------------- | ---- | --------------------------------------------------------------- | ----- |
| 1                                   | 50   | green                                                           | 78 s  |
| 2                                   | 49   | green                                                           | 79 s  |
| 3, with 14 CPU processes on purpose | 41   | three reds, all three by deadline (see "Tests with a deadline") | 575 s |

The peak includes the watcher's own connection and those the gate's tests open on purpose, and stays
below the cap of 72 in all three, and far below `main`'s (71, 86, 91, and 84 with load). The real peak
is lower than the cap because each file reserves more than it uses (the common ones use 4 to 6 and
reserve 9). No file came closer than 2 to its limit.

- **With a lower cap**: lowered by hand to 45, the peak was 30; files waited their turn and the run
  produced the same deadline failure as below, with no connection errors.
- **Who puts it there now**: at the peak, from 11 to 31 unnamed pools, up to 22 of the read pool
  (`legacy.test.ts`, which keeps several stores open until the end) and 2 to 6 owners.
- **What it costs**: without load the run takes as long as `main` (78 and 79 s against 84 and 195 s).
  With the machine loaded it takes somewhat longer because each file waits for its place: 575 s against
  501 s of `main` under a similar load (14 CPU processes, besides the rest that runs on the machine).
  That is the price of the cap. The attempts of whoever waits are new connections: in the loaded run
  they were 1,935 of the 3,525 connections opened, against 0 of 1,888 in `main` (about 5 per second).
- **Waiters and the margin**: with 40 and with 120 reservations waiting at once against a full cap (a
  single process, 10 s), the maximum number of connections open by waiters was 4 and 5. The margin of 25
  covers them with room. It is a measurement, not a guarantee (see "What the gate does not see").
- **Per file** (`MIXTO_TEST_GATE_REPORT`, 122 files): 14 go over 5 connections and 47 open none (they
  reserve anyway: it is not known in advance which ones will). The largest are `legacy` (22 to 28),
  `jobs` (14), `query-cache` (13) and the store's `postgres` (12). Their reservations are declared with
  a margin over what was measured. The per-file peak varies with load (`legacy`'s went from 22 to 28):
  that is why the reservation has a margin, and a file that goes over fails, naming itself.

### Tests that exceed their deadline on a loaded machine

With the machine heavily loaded, three tests exceed their deadline, **also in `main` without the gate**:
`postgres-session.settings.test.ts` ("tienen cada una un texto que saben escribir…", 5 s),
`files-sweep.test.ts` ("con más de 200 subidas vencidas…", 30 s) and, in one run,
`connection-delete.test.ts` ("dos pasadas a la vez", 5 s). Without load they pass: in the 9 unloaded
runs with the gate and in the 2 of `main`. The first failed in 3 of the 5 runs of `main` on a loaded
machine and in 7 of 7 with the gate; to find out whether the gate makes it worse, that file was run
alone, with 24 CPU processes at once: it failed 3 of 3 in `main` and 3 of 3 on this branch, with the
same time (5.0 s). It is a short deadline over 260 cases, and the gate does not change how long they
take. No deadline was raised. They remain open.

## What happens to the per-package fix

`maxWorkers: 4` of `platform`, `db`, `connector-postgres` and `web` **stays**, but no longer for
connections (the gate bounds those, whatever the number of threads): it bounds concurrent CPU work.
Measured without it (the four, with the machine loaded): the peak was 39, below the cap: connections no
longer depend on that. But without it dozens of processes are left waiting and retrying, and removing it
was not shown to save anything. So it stays. The rest of the fix (tests open only what they need)
remains, because it is a matter for each file, not for the total.

## For the tasks that follow

- A new test file with a database needs nothing: it reserves 8. If it goes over 8, the error names the
  file and says where to raise it (the package's `vitest.config.ts`, `files`). To know how much it
  needs: `MIXTO_TEST_GATE_REPORT=/ruta/pico.jsonl pnpm test` writes one line per file with its peak.
- A new package whose tests open connections to the test database has to add `@mixto/db` in
  `devDependencies` and `...connectionGate({ default: 8 })` in its `vitest.config.ts`. Without that, its
  first connection fails, saying what is missing.
- A test that launches processes that connect to the database adds what they open to its file's
  reservation, like the three above.
- Whoever raises the cap (`DEFAULT_CONNECTION_CAP`, in `test-gate.ts`) has to keep the margin: cap plus
  8 cannot exceed the factory server's 97 connections.
- End-to-end walkthroughs do not go through the gate.
