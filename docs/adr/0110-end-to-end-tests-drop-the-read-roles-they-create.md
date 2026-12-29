# 0110. The walks delete the read roles they create

Date: 2026-11-22. Status: in main, not reviewed. Fix (it comes from "What remains open"
of another change, ADR 0053). What is marked as a proposal was not asked for.

## What was happening

Each connection of files or of a resource that a walk uses makes the store create a schema and
a role `mixto_reader_*` (ADR 0033, 0064). Roles belong to the whole server. What the harness did
did not touch them: `resetInstallation` empties the app's tables, not the schema or the role, and `serve.ts`
drops the database `mixto_flows*` on startup, and with the database go the role's permissions but not the role.
The cleanup of ADR 0053 does not take them while the database lives (they have permissions in it) or afterwards
(it only runs in the `pnpm test` tests). Measured on this machine: six more roles per complete
run of the walks, and no run removed them.

## Decision

The harness deletes what it creates, at three moments (`apps/web/e2e/limpieza.ts`):

1. **Each walk, on starting** (`resetInstallation`), before emptying the tables. That deletes
   what the previous walk left even if it failed halfway.
2. **`serve.ts`, before recreating the database**: what a run cut without closing left (hard Ctrl-C,
   dead process), which otherwise would be left without a database that names it.
3. **The closing of the run** (`globalTeardown`), also if a walk failed: it deletes everything and
   checks that the roles did not grow. If they grew, the run fails and says which ones.

**It is deleted the app's way.** For each `connection` row that left a schema or role, the real store's
`dropConnection` is called, the same the app uses on deleting a connection: it removes the
schema, the permissions and the role, and leaves the "no longer exists" mark so that nothing creates it again.
The rows have to be read before emptying the tables: hence the order. Deleting a connection from
the screen does not exist yet (it is F6's): this is what the app does inside on deleting it, without
skipping anything.

**What the store cannot name** (a role whose connection no longer has a row, for example because a
walk emptied the tables midway) is deleted directly (`drop owned by` and `dropRoleIfExists`), and only
if it has something of its own in that installation's database. A role's name carries the database, so
cleaning an installation does not touch another's role or those of the `pnpm test` tests.

### The check

`roles-antes.ts` (global setup) notes which roles there are; `roles-despues.ts` (global teardown) deletes and
compares **by name**. It fails with a role that was not there before and that has something of its own only in the walks'
databases. It does not compare how many there are on the whole server: a test file of another
process, using the same server, creates and deletes its roles at the same time, and comparing numbers would fail
through no fault of the walks. With two runs in a row, if each ends with the same it started
with, the second ends like the first. Measured with the deletion disconnected (the previous
code): the run fails with the list of the six roles that were left.

### What is assumed, and what happens if it fails

- **Nobody uses the installation while it is cleaned.** The walks go one at a time and the turn
  (`e2e-con-turno.sh`) prevents two runs. Two cleanups at once are tolerated: the store takes
  its locks and `dropRoleIfExists` tolerates another deleting the same role. **It was not true**: `drop owned by` of two roles of the same database shares the database's row in the catalog and
  failed with `tuple concurrently updated`. Since [ADR 0115](0115-tests-that-do-not-depend-on-machine-speed-2.md)
  cleanups take a server lock and do not run at once. If an installation was still
  being used, the worst is that the app receives a permission error on reading a deleted role and the walk
  fails with a clear message: no data is lost, they are test databases.
- **A dead run without closing** leaves roles until the next startup (point 2). Until
  then, they grow; nothing is lost.
- **The cleanup fails** (it cannot connect, a role with permissions in another database): the walk or
  the closing fails with the error, which names the role.

## For the tasks that follow

- A walk that creates something outside the app's tables (a schema, a role, a file in the
  S3 service) has to delete it in `limpieza.ts`: what the harness does not delete, nobody deletes.
- When deleting a connection exists in the app (F6), `limpieza.ts` can go to asking
  the app for it instead of calling the store.
- A new installation of the walks is added to `ALL_INSTALLATIONS` (`limpieza.ts`).
