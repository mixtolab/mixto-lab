# 0115. Tests that do not depend on machine speed (2): cleanups, the large reservation and pool deadlines

Phase and task: F1

Date: 2026-11-22. Status: in main, not reviewed. Fix for other pending items and point 3 of another
change (N3, maintenance). It follows [ADR 0092](0092-tests-that-do-not-depend-on-machine-speed.md) (wait
for the fact, not the clock) and [ADR 0042](0042-test-deadlines.md) (no deadline is raised). It touches
no sensitive route: the product files it changes are test support (`packages/db/src/test-*`) and the
walkthrough harness (`apps/web/e2e/limpieza.ts`). Anything marked as a proposal was not requested.

## What was happening

Three tests went red in the local control of a PR that did not touch them, on a busy machine:

1. **Two concurrent cleanups failed with `tuple concurrently updated`.** The walkthrough cleanup
   (`apps/web/e2e/limpieza.ts`, ADR 0110) promised two concurrent ones would not interfere.
2. **A large gate reservation never got in.** The test assumed that while the large one waited its 200
   ms, the small ones cycled in 80 ms: on a busy process, they did not.
3. **Healthy work ran against a 300 ms deadline (point 3).** The pool, job runner and app `db.ts` tests
   gave the pool a short deadline and then, through it, opened a connection, ran `begin`, an `insert`,
   `select 1` and closed the run. A process stalled longer than the deadline cuts a statement that had
   already answered, because Node handles timers before network on resuming (measured in the review).

## Decision

### 1. Cleanups do not run concurrently: a server lock

**The measured cause** (the issue said it was unchecked). An open transaction running one cleanup
statement and another session running the next: if the second waits and the first commits, the second
fails with `tuple concurrently updated` (XX000); if it does not wait, they share no row. Against
Postgres 16, in pairs:

| Pair of statements                                                       | Do they share a row? |
| ------------------------------------------------------------------------ | -------------------- |
| `drop owned by` of the same role, same database                          | yes (XX000)          |
| `drop owned by` of two different roles, same database                    | yes (XX000)          |
| `drop owned by` of a role and `revoke … on database` of another, same db | yes (XX000)          |
| `drop owned by` of a role and `drop schema … cascade` of another         | no                   |
| two `drop schema … cascade`, same database                               | no                   |
| `drop owned by` of different roles in two databases                      | no                   |
| `drop owned by` of the same role with permissions in two databases       | yes (XX000)          |

What they share is the database's row in `pg_database` (which holds each read role's `connect` grant)
and the role's row in `pg_authid`. Since cleanup reads the role list before deleting, the other also
fails with `role "…" does not exist` (42704). Reproduced with 30 rounds of 4 concurrent cleanups over 6
roles: 45 of 120 failed, 32 with XX000 and the rest with 42704.

**The lock.** Each cleanup (`dropReaderStoresIn`) takes, before opening anything or reading the list, a
Postgres session lock (`pg_advisory_lock`) and releases it when done (`withServerLock`, in
`packages/db/src/test-database-cleanup.ts`, next to the locks of ADR 0053). Two concurrent cleanups
queue: the second starts after the first finishes and finds its targets already deleted.

- **Scope: the server, not the database.** Roles are server-wide, and grants on a database live in a
  shared-catalog row, not in the database. A per-database lock would suffice today (per the table, two
  databases with different roles do not collide), but only because each role's name includes its
  database (the store's `roleOf`): a naming assumption the lock need not make. A server lock works even
  if two databases share a role, at no cost: a cleanup takes a few seconds and walkthroughs run them one
  at a time.
- **Where the lock lives.** Advisory locks belong to the database where they are taken. All cleanups
  take it in the administration database (`postgres`) of the server of the database they clean
  (`serverLockUrl`: the same URL with another database), not in the one they clean: so it also holds
  across cleanups of different databases and does not depend on the walkthroughs' variable.
- **The lock has its own connection**, open for the cleanup's duration and from no pool. A pool closes
  idle connections after 10 s and the session lock would silently go with it.
- **No wait timeout.** The holder takes as long as it takes; the waiter cannot know how long, and a
  timeout would fail the second because of the first's slowness. If the holder dies or its connection
  drops, Postgres releases the lock.
- **What it does not cover.** Anyone changing grants on those rows outside cleanup (the app, using the
  installation during cleanup) is not covered. That is ADR 0110's assumption: nobody uses the
  installation while it is cleaned.

### 2. The large reservation waits for facts

The test no longer sleeps or counts rounds. Eight small ones request two at a time, and each releases
its place **only** when the cap is full and the previous releaser has already been replaced by a waiter,
or when the large one is first in line (visible in the database: it holds the "first" lock,
`lockHolder`, which only the one moved to the front takes; admission cannot be used to see it, because
every ordinary attempt also takes it for a few milliseconds), or when the test is over. So there is
never more than one free place: without the move-to-the-front rule, the large one cannot collect the
whole cap and the test goes red on any machine. With the rule, the small ones bounce at admission,
release, and the large one gets in. This test does not catch a large one that moves to the front but
does not keep the admission: the same gate's admission tests do (three go red with that change). It
checks what it did before: the large one gets all the places, no small one gets in while it is inside
(it waits for eight small-one rejections while inside), and once released the small ones proceed.

The only remaining duration is the large one's wait (30 s, `waitMs`): it cuts off what has already
failed and decides nothing.

Rerunning the whole file on a loaded machine exposed another test of the same kind, fixed here: "la
comprobación de después de detenerlo dice qué faltaba" stopped the child with a 500 ms admission
deadline, and two later checks assumed they would run before the database revoked it (2 red out of 20).
The deadline is now an hour: what the test checks (what is missing when the case is not set up) is
unchanged and no longer depends on the machine.

### 3. Healthy work runs against no deadline (point 3)

The pool (`pool.test.ts`), runner (`jobs.test.ts`) and `db.ts` (`db.test.ts`) tests no longer run
healthy work against a short deadline: there is none. They give the pool deadlines of hours (the longest
the configuration allows, in `db.test.ts`) and the test clock (`controlDeadlines`,
`packages/db/src/test-deadlines.ts`) captures the timers the pool sets with them and never lets them
run. Healthy work (opening a connection, `begin`, `insert`, `select 1`, closing the run) is never cut.
What the intermediary stalled (`startStallingProxy`) only ends through its deadline: the test waits for
the pool to set it, **checks which deadline it set**, and releases it.

What each test guards, and why it now does it better:

- Before: "the long one survives 1.5 s with a 300 ms short deadline". Now: the deadline the pool sets
  for work inside a task is the long one; if that rule breaks it is the short one and the test goes red
  immediately (before, only if the statement exceeded the short deadline).
- A transaction's statements share the connection's deadline: a scope could not separate `begin`, the
  first `insert` and the stalling one. With deadlines that never run, `begin` and the first `insert` are
  truly healthy.
- Requesting a connection (`connectTimeoutMs`) also sets its timer when opening the connection that
  fills the pool; now it does not run.

The clock only captures timers whose delay is one it was given (Vitest's and others pass through) and
never runs on its own, even with a busy thread (there is a test with the thread blocked 500 ms).

## What is assumed, and what happens if it fails

- **Shared-catalog changes go through cleanup.** Otherwise (the app, a test creating or deleting roles
  concurrently) the old error appears: `tuple concurrently updated` or `role does not exist`, raised to
  whoever did it. Nothing is lost or corrupted: these are test databases.
- **The lock connection does not drop mid-cleanup.** If it does, Postgres releases the lock and another
  cleanup can start: the collision produces the error above.
- **The holder does not freeze without dying** (a `SIGSTOP`). The waiter waits until it resumes or dies,
  up to its runner's timeout (Playwright or the test). Nothing is lost.
- **A captured deadline never fires on its own.** If a test forgets to release it, the waiter waits
  until the test timeout: it fails, never passing vacuously.
- **The pool and `pg-pool` set their deadlines with the global `setTimeout`**, which the test clock
  replaces. If a `pg` change kept its own timer reference, deadlines would run for real again and the
  test would hang until its timeout (each waits for the pool to set its deadline): never a false green.
- **The `postgres` database exists and the walkthroughs' user can connect to it.** It is the
  administration database of the tests and the walkthroughs (`ADMIN_DATABASE_URL`, ADR 0071), and the
  user need not be a superuser. If it does not exist or the user cannot connect, cleanup fails on
  connecting with Postgres's error, before touching anything.
- **Cleanups wait behind others in `pnpm test`.** The `e2e-limpieza.test.ts` and
  `e2e-limpieza-carrera.test.ts` tests run in separate Vitest threads and share the server lock: a
  cleanup may wait for the other's rounds. That is the cost of server scope; no timeout is raised for it
  (ADR 0042).

## For the tasks that follow

- A walkthrough or test that changes server roles or grants (`create role`, `drop role`, `grant`,
  `revoke`, `drop owned`) concurrently with another takes the server lock (`withServerLock`), with its
  own name; or runs one at a time.
- A pool-deadline test gives deadlines no clock will reach and uses `controlDeadlines`: never a short
  deadline around healthy work. If it tests which deadline a statement carries, it checks the deadline
  set, not the duration.
- `controlDeadlines` identifies a deadline by its number: each test uses numbers no other timer in its
  file uses (those of `pool.test.ts` are 3 000 001 and 6 000 002 ms).
- The other change's remaining eight points are out of scope for this ADR.

## How it was checked

See the PR (and the internal log entry): the deliberate breakages and what went red, main's tests
against this code and the twenty runs on a loaded machine.
