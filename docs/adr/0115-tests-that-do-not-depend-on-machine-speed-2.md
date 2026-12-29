# 0115. Tests that do not depend on how long the machine takes (2): the cleanups, the big reservation and the pool's deadlines

Date: 2026-11-22. Status: in main, not reviewed. Fix of other pending items and of point 3
of another change (N3, maintenance). It follows [ADR 0092](0092-tests-that-do-not-depend-on-machine-speed.md)
(wait for the fact, not the clock) and [ADR 0042](0042-test-deadlines.md) (no deadline goes up).
It touches no sensitive route: the product files it changes are test support
(`packages/db/src/test-*`) and the harness of the walks (`apps/web/e2e/limpieza.ts`). What is marked
as a proposal was not asked for.

## What was happening

Three tests went red in the local control of a PR that did not touch them, with the machine
busy:

1. **Two cleanups at once failed with `tuple concurrently updated`.** The cleanup of the
   walks (`apps/web/e2e/limpieza.ts`, ADR 0110) promised that two at once do not get in each other's way.
2. **A big reservation of the gate did not get in.** The test assumed that while the
   big one waited its 200 ms, the small ones went round in 80 ms: with the process busy, it did not happen.
3. **What is healthy ran against a deadline of 300 ms (point 3).** The tests of the pool, of the
   job runner and of the app's `db.ts` gave the pool a short deadline and ran through
   it opening a connection, `begin`, an `insert`, `select 1` and closing the run. A process
   busier than the deadline cuts a statement that had already answered, because on returning Node
   attends first to the clock and then to the network (measured in the review).

## Decision

### 1. The cleanups do not run at once: a server lock

**The cause, measured** (the issue said it was not checked). An open transaction with a
cleanup statement and another session with the following one: if the second waits for the first and the
first commits, the second fails with `tuple concurrently updated` (XX000); if it does not wait, they do not
share a row. Against Postgres 16, in pairs:

| Pair of statements                                                       | Do they share a row? |
| ------------------------------------------------------------------------ | -------------------- |
| `drop owned by` of the same role, same database                          | yes (XX000)          |
| `drop owned by` of two different roles, same database                    | yes (XX000)          |
| `drop owned by` of a role and `revoke … on database` of another, same db | yes (XX000)          |
| `drop owned by` of a role and `drop schema … cascade` of another         | no                   |
| two `drop schema … cascade`, same database                               | no                   |
| `drop owned by` of different roles in two databases                      | no                   |
| `drop owned by` of the same role with permissions in two databases       | yes (XX000)          |

What they share is the database's row in `pg_database` (the `connect` permissions of each read
role are in it) and the role's row in `pg_authid`. With the cleanup reading the list of roles
before deleting, the other one also fails with `role "…" does not exist` (42704). Reproduced with 30
rounds of 4 cleanups at once on 6 roles: 45 of the 120 cleanups failed, 32 of them with
XX000 and the rest with 42704.

**The lock.** Each cleanup (`dropReaderStoresIn`) takes, before opening anything or reading the list,
a Postgres session lock (`pg_advisory_lock`) and releases it on finishing (`withServerLock`, in
`packages/db/src/test-database-cleanup.ts`, next to the locks of ADR 0053). Two cleanups at
once queue up: the second starts when the first has finished, and finds deleted what it was going
to delete.

- **Scope: the server, not the database.** Roles belong to the server, and permissions on a database
  are in a row of a shared catalog, not in the database. With one lock per database it would be enough today
  (the table above: two databases with different roles do not touch), but only because the name of
  each role carries its database (`roleOf` of the store): an assumption about names that the lock has no
  reason to make. The server one works even if two databases share a role, and costs nothing: a
  cleanup lasts a few seconds and the walks do them one at a time.
- **Where the lock lives.** Advisory locks belong to the database in which they are taken. All
  cleanups take it in the administration database (`postgres`) of the server of the database they clean
  (`serverLockUrl`: the same URL with another database), not in the one they clean: so it also holds between
  cleanups of different databases and does not depend on the walks' variable.
- **The lock's connection is its own** and stays open while the cleanup lasts: it does not come from anyone's
  pool. A pool closes its idle connections at 10 s and the session lock would go
  silently with it.
- **No wait deadline.** How long whoever holds it takes is how long it takes; whoever waits cannot
  know it, and a deadline would make the second fail because of how slow the first is. If whoever holds it
  dies, or its connection drops, Postgres releases it on its own.
- **What it does not cover.** Someone who changes permissions of those rows without going through the cleanup (the
  app, using the installation while it is cleaned) stays outside. It is the assumption of ADR 0110: nobody
  uses the installation while it is cleaned.

### 2. The big reservation waits for facts

The test no longer sleeps or counts rounds. Eight small ones ask two at a time and each one releases its place
**only** when the cap is full and the one that released before has already been replaced by another that was waiting, or
when the big one is already first in line (it is seen in the database: it holds the "first" lock,
`lockHolder`, which only whoever passed to the front takes; the admission does not work to see it, because every common
attempt also takes it, for a few milliseconds), or when the test is over. So there is never more than one
free place at once: without the rule of passing to the front, the big one cannot gather the whole cap and the
test goes red regardless of the machine. With the rule, the small ones bounce at the admission, release and
the big one gets in. What this test does not see is a big one that passes to the front but does not keep the
admission: the admission tests of the same gate see that (three go red with the change).
It checks the same as before: the big one gets in with all the places, no small one gets in while
it is inside (the fact of eight rejections of the small ones while it is inside is waited for), and on releasing it the
small ones go on.

The only time left is that of the big one's wait (30 s, `waitMs`): it cuts what has already failed,
it decides nothing of what happens.

On repeating the whole file with the machine loaded another test of the same class came out and was
fixed here: "la comprobación de después de detenerlo dice qué faltaba" stopped the child with an
admission deadline of 500 ms, and two later checks assumed they reached them before the
database took it away (2 red of 20). Now the deadline is an hour: what the test looks at (what is missing
when the case is not set up) does not change, and it does not depend on the machine.

### 3. What is healthy runs against no deadline (point 3)

The tests of the pool (`pool.test.ts`), of the runner (`jobs.test.ts`) and of `db.ts`
(`db.test.ts`) do not set what is healthy to run against a short deadline: there is no short deadline anymore. They give the
pool deadlines of hours (the longest the configuration admits, in `db.test.ts`) and the test's
clock (`controlDeadlines`, `packages/db/src/test-deadlines.ts`) takes the timers the pool
sets with them and does not let them run. What is healthy (opening a connection, `begin`, `insert`, `select 1`,
closing the run) is never cut. What the intermediary stalled (`startStallingProxy`) is only ended
by its deadline: the test waits for the fact that the pool set it, **looks with which deadline**, and
releases it.

This is what each test takes care of, and why it now does it better:

- Before: "the long one survives 1.5 s with a short deadline of 300 ms". Now: the deadline the pool sets
  for what runs inside a task is the long one, and if that rule is broken, it is the short one and the
  test goes red at once (before it went red only if the statement exceeded the short deadline).
- Two statements of a transaction share the connection's deadline: `begin`, the first `insert` and
  the one that stalls could not be separated with a scope. With deadlines that do not run, the `begin` and the
  first `insert` are truly healthy.
- Asking for a connection (`connectTimeoutMs`) sets its timer also when opening the connection that fills the
  pool; now it does not run.

The clock only takes the timers whose deadline is one of those it was given (Vitest's and the others
pass as they are) and does not run on its own even with the thread busy (there is a test, with the thread stopped 500 ms).

## What is assumed, and what happens if it fails

- **Whoever changes the shared catalog does it through the cleanup.** If not (the app, a test that
  creates or deletes roles at the same time), the error is the previous one: `tuple concurrently updated` or
  `role does not exist`, which reaches whoever did it. Nothing is lost or corrupted: they are test
  databases.
- **The lock's connection does not drop mid-cleanup.** If it drops, Postgres releases the lock and
  another cleanup can get in at once: the clash is again the error above.
- **Whoever holds the lock does not stop without dying** (a `SIGSTOP`). Whoever waits waits until
  it continues or dies, up to the deadline of whatever runs it (Playwright, or the test). Nothing is lost.
- **A captured deadline never runs on its own.** If a test forgets to release it, whatever waits stays
  waiting until the test's deadline: it fails because of that, it does not pass vacuously.
- **The pool and `pg-pool` set their deadlines with the global `setTimeout`**, which is what the test's
  clock replaces. If a change in `pg` kept its own reference to the clock, the deadlines
  would run for real again and the test would hang until its deadline (each one waits for the fact
  that the pool set its own): it never stays falsely green.
- **The `postgres` database exists and the walks' user can get into it.** It is the administration
  database of the tests and the walks (`ADMIN_DATABASE_URL`, ADR 0071), and the user
  does not need to be a superuser. If it does not exist or cannot get in, the cleanup fails on connecting with
  Postgres's error, before touching anything.
- **Cleanups wait behind others in `pnpm test`.** The tests of
  `e2e-limpieza.test.ts` and of `e2e-limpieza-carrera.test.ts` run in different Vitest threads and
  share the server lock: a cleanup can wait for the rounds of the other. It is the cost
  of the server scope; no deadline is raised for it (ADR 0042).

## For the tasks that follow

- A walk or a test that changes roles or permissions of the server (`create role`, `drop role`,
  `grant`, `revoke`, `drop owned`) at the same time as another takes the server lock
  (`withServerLock`), with a name of its own; or runs one at a time.
- A test of a pool deadline gives it deadlines that no clock reaches and uses `controlDeadlines`:
  not a short deadline with what is healthy inside. If what it tests is which deadline a statement carries, it looks at
  the deadline set, not at how long it lasts.
- `controlDeadlines` takes the deadline by its number: each test uses numbers that no other timer of
  its file uses (those of `pool.test.ts` are 3 000 001 and 6 000 002 ms).
- The other eight points of another change are left out of this ADR.

## How it was checked

See the PR (and the entry in the internal log): what was broken on purpose and the red of each
thing, main's tests against this code and the twenty runs with the machine loaded.
