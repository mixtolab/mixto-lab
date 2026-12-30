# 0188. The gap tests brake the writing of `pg_type`, not its reading

Phase and task: Fix

Date: 2026-11-27. Status: accepted, reviewed. Fix. The technique lives in
`packages/db/src/test-catalog-gap.ts` (`raceInTheGap`, exported by `@mixto/db/testing`), and it is
used by the two tests of ADR 0180: «una instancia que crea el diario mientras otra lo confirma
entre medio…» (`packages/db/src/migrate.test.ts`) and «una instancia que crea las tablas mientras
otra las confirma entre medio…» (`packages/platform/src/materialization/store-tables.test.ts`).
It adds a note to ADR 0180, "How it is tested". Only tests change: the code of the migrations and
of the store stays the same.

## What was happening

The two tests provoke the race: another creation of the same table is committed between
the instance looking whether the table name is free and looking whether that of its row type is.
The database then answers "type already exists" (42710). To open that gap, a session of the
test took `pg_type` whole (`access exclusive`), and the instance, with its single connection
"warmed up" beforehand, was left waiting to read `pg_type` right when looking at the type.

They failed twice with the machine loaded: `migrate.test.ts` timed out waiting for the instance to
reach the gap (control), and `store-tables.test.ts` received 42P07 instead of 42710
(gate of another change). Isolated they always passed.

## The cause, with evidence

**The instance waited for `pg_type` before the gap, because its catalog cache had been emptied.**
Creating a table looks up many things in `pg_type` before looking at the table's type: the type of each
column, and whether the names of the `SERIAL` sequence are free. If the connection already has them in
its cache, it does not read `pg_type`. That is why it was warmed up. If the cache is empty, it reads them, and with
`pg_type` taken whole it is left waiting there, before looking at the table name. When the
other creation is committed, the instance sees the table and answers 42P07. If the test expected to see the
sequence created (`migrate.test.ts`), it never sees it and times out.

**How the cache is emptied without anyone touching it.** Each catalog change, in any database of the
server, leaves notices in a queue shared by all the connections. Each connection reads them on
taking a lock, on starting a statement or when the server warns it that it is falling behind, if
it is idle. The queue has a fixed size (`MAXNUMMESSAGES` in
`src/backend/storage/ipc/sinvaladt.c` of Postgres). If a connection does not read and falls behind more than
what fits, the server marks it, and on reading again it empties its whole cache. It happens when other
tests do a lot of DDL in the same Postgres and the connection is waiting for a lock or does not get
the CPU.

**What was measured.** With `node brake.mjs <url> <freno> <warm|cold> <journal|store>` (in the PR, with
its text): a connection does the same creation as each test, with the brake of before or that of
now, with the cache hot or emptied on purpose. To empty it, the connection waits for a lock
of the test while another database commits 400 times creating and dropping a table; afterwards the
lock is released. The test of the technique does the same with a temporary table, which leaves the same notices
without loading the disk. What `pg_locks` showed for that connection on being braked, and what it answered, in
Postgres 16 and 17 (the same in both):

| Brake                       | Cache   | What it was waiting for                                                | It answered |
| --------------------------- | ------- | ---------------------------------------------------------------------- | ----------- |
| `access exclusive` (before) | hot     | reading `pg_type`; it had `pg_class` and, in the journal, the sequence | 42710       |
| `access exclusive` (before) | emptied | reading `pg_type`; it had nothing else                                 | 42P07       |
| `share` (now)               | hot     | writing `pg_type`; it had `pg_class` (and the sequence)                | 42710       |
| `share` (now)               | emptied | writing `pg_type`; it had `pg_class` (and the sequence)                | 42710       |

The row "before, emptied" is the two failures of the controls: that of the journal times out because it never sees
the sequence, and that of the store, which only looked at the wait, lets the 42P07 through.

What was not reproduced with natural load is in "The series".

## Decision

1. **The brake does not let `pg_type` be written, but does let it be read:** `lock table pg_catalog.pg_type in
   share mode`. The instance does all its lookups, in the cache or reading `pg_type`. It already looked at the
   table name and that of its type, without seeing the other creation, which was not committed. It is left
   waiting to write the type of its table. There the other is committed and the brake released. On
   writing, the database finds the type of the other and answers 42710 from `TypeCreate`
   (`pg_type.c`, the error that arrives says so). It is the same race: the other creation is committed
   after the instance looked at the name. It does not depend on the cache.
2. **The signal that it arrived is a single one, the same for the two tests:** a process of the database
   waits for `RowExclusiveLock` on `pg_type`. It is no longer necessary to see the sequence, compare the
   statement or warm up the connection, and the tests no longer do so.
3. **A single place.** `raceInTheGap({ db, monitor, instance, theirs, run })` opens the other creation
   without committing, puts the brake, runs the instance's thing, waits for it to arrive, commits, releases and
   returns how it ended. It notes the errors of the instance's statements, both those of
   `pool.query` and those of the connections the pool lends.
4. **It does not accept a run that did not go through the gap.** It fails, with what
   `pg_stat_activity` and `pg_locks` showed for each process of the test database, if the instance:
   - does not reach the brake in 25 s (`vi.waitFor` cuts it),
   - ends without arriving,
   - or arrives and does not collide with 42710.

   If it fails with the instance still running, it cuts its processes before releasing the brake (see
   "Changes from the review").

   Before, that of the journal could pass with a 42P07 if the instance was braked after creating the
   sequence and before the gap.

## What is assumed

- **That the first write of `pg_type` of the statement is that of the table's type.** The
  sequences have no row type, and the error confirms it: it names the table's type. If a
  version of Postgres wrote another type first, the instance would brake there: the
  other creation is committed to it too early, it answers something else, and `raceInTheGap` fails saying it did not collide.
  It does not stay green without testing anything.
- **That the notice queue and its emptying are as described.** The test of the
  technique itself checks it: the emptied connection waits for `pg_type` on naming a type it knew before. If it stopped
  being emptied, that test fails saying the cache was not emptied.
- **That the setup of the test and the 25 s of `raceInTheGap` fit in the test deadline** (60 s
  the two of ADR 0180). If they do not fit, vitest declares the test timed out and the text of the failure does not
  arrive. With load 73, that of the journal failed at 49 s and that of the store at 40 s, with its text
  (review): the margin left was 11 s. The setup was not measured apart.

## How it is tested

In `packages/db/src/test-catalog-gap.test.ts`:

- «con la caché del catálogo de la instancia vacía, la creación llega al hueco y choca con 42710».
  It empties the connection's cache as in the experiment. It checks that it was emptied: with `pg_type`
  taken whole, naming a type the connection knew makes it wait. Afterwards it runs the race.
  With the brake of before it gives red: the instance waits to read `pg_type` without having created anything, and the
  failure says so.
- «si la instancia espera otra cosa antes del hueco, la falla dice qué esperaba cada proceso»,
  «si la instancia termina sin escribir pg_type…» and «si la instancia llega al freno y no choca…».
  Without the check of the 42710, the last one gives red.

The two tests of ADR 0180 use `raceInTheGap` and check the text of the 42710. With the
`migrate.ts` and the `postgres.ts` of before (`f4c2e799^1`), both give red because the
instance ends with that 42710.

### The series

With `serie.sh <etiqueta> 1 10 <antes|despues> 2` (in the PR, with its text). Each run goes through the
turn and has the load of the gate (`arrancarCarga`, 12 processes). Two sessions, each in its own
database of the same Postgres, create and drop temporary tables without stopping. A vitest of
`@mixto/db` and another of `@mixto/platform` run at once. "Before" are the tests of main with one more line, which
keeps what `pg_locks` showed for the instance on timing out or on releasing it (`DIAG701`).

| Series                  | Runs | Load at the end (1 min) | Journal  | Store    | `test-catalog-gap` |
| ----------------------- | ---- | ----------------------- | -------- | -------- | ------------------ |
| "before" (main's brake) | 10   | 24 to 56                | 7 in red | 9 in red | (does not exist)   |
| "after" (`bad76068`)    | 10   | 20 to 39                | 10 of 10 | 10 of 10 | 10 of 10 (4 each)  |

The 16 failures of "before" show the same: the instance waits to read `pg_type` (`AccessShareLock`)
without another relation taken. That of the journal times out; that of the store times out or receives 42P07. It is the natural
load, without emptying the cache on purpose. With four DDL sessions on ordinary tables and without the
load of the gate, the author of the issue did not reproduce it (15 of 15). With eight sessions on ordinary
tables, creating and dropping the test databases waited so much for the disk that the tests timed out before
getting to the race: that intensity was discarded.

## For the tasks that follow

- A test that needs to brake a session inside a server statement brakes a
  **write** the statement always makes, not a read the cache may spare.
- If another creation outside a lock needs its race test (ADR 0180, "For the tasks that
  follow"), it uses `raceInTheGap`. It serves for any `create table` whose row type collides.
- A gap that does not go through writing `pg_type` (an index, a schema) needs its own brake. The
  same idea holds: the brake is put on the write.

## Changes from the review

Review of 27-Nov-2026 (review PR over `claude/arreglo-701`). One serious finding, fixed.

**Serious: when the instance did not reach the brake, that of the journal could time out without saying why.**
It happened with the machine loaded, which is exactly what another change asks. On failing, `raceInTheGap` undid
the other creation and released the brake, but did not stop the instance. That of the journal went on and migrated
whole. The `closeDatabase` of the test waited for it to finish, because `pool.end()` of `pg-pool`
waits for the lent connections. The comment said the opposite ("it is cut by whoever closes its
pool"). Under load, that migration went past the 60 s of the test, and vitest was left with its "Test
timed out in 60000ms", without `pg_locks` or `pg_stat_activity`.

How it was seen:

- with the brake of before put on purpose in `raceInTheGap` and the load of the series (load 52), that
  of the journal gave "Test timed out in 60000ms";
- without load, the same failure arrived at 25.8 s with its text, because migrating there takes less than 1 s.

**The fix.** If `raceInTheGap` fails before `run` ends, it cuts the processes of the
instance with `pg_terminate_backend` before releasing the brake and the other creation (`stopInstance`).

- They are of the instance:
  - the processes of the connections its pool lent it;
  - those that appeared in the test database after `run` started. That way also comes in a
    connection that is still opening (in the dump, the instance waited in the `set_config`
    of `TimedPool`).
- `pg-pool` removes its error listener from the connection it lends. That is why, before cutting it, one is
  put on it: the cut does not leave an error without an owner.
- If any stays alive, the failure says so.
- In the text of the failure, those processes come out as «the instance», not as «another session».

The new test is «si la instancia no llega al freno, la falla la corta y lo que tenía pendiente
no sigue» (`test-catalog-gap.test.ts`). The instance is left waiting for a lock of the test and
has something pending afterwards. Without the cut it gives red, because the instance keeps waiting for the
lock. With the brake of before and load 73, that of the journal now fails at 49 s with its text and
names the instance.

The rest was checked and holds:

- The brake in `share mode`, in Postgres 16 and 17, with the cache hot and emptied, in the shapes of the
  journal, of the store and with `identity`: the instance waits for `RowExclusiveLock` on `pg_type` with
  its sequence already created, and answers 42710.
- The other creation holds no catalog locks until committing, so putting the brake does not
  wait.
- With the `migrate.ts` and the `postgres.ts` of before, both give red because of the 42710 of
  `TypeCreate`.
- Series of the review, with the load of the gate and four DDL sessions in other databases:
  - main's brake gave 3 of 3 in red for the two tests (load 28 to 57);
  - that of the PR gave 6 of 6 in green for all six (load 37 to 60).
- Without the check of the 42710, «llega al freno y no choca» gives red.

A precision of "What is assumed": `raceInTheGap` accepts any 42710. If the statement
wrote another type first that also collides, the failure would not be given by `raceInTheGap` but by the
assertion of each test on the text, which names the table's type. It would happen with a version
that gave a row type to the `SERIAL` sequence. In 16 and 17 it does not have one; other versions were not
tested.
