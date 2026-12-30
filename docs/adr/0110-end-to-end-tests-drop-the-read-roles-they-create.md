# 0110. The walkthroughs drop the read roles they create

Phase and task: F1

Date: 2026-11-22. Status: in main, not reviewed. Fix (from another change's "What remains open", ADR
0053). Anything marked as a proposal was not requested.

## What was happening

Every files or resource connection a walkthrough uses makes the store create a schema and a
`mixto_reader_*` role (ADR 0033, 0064). Roles are server-wide. Nothing the harness did touched them:
`resetInstallation` empties the app's tables, not the schema or role, and `serve.ts` drops the
`mixto_flows*` database on startup, which removes the role's permissions but not the role. ADR 0053's
cleanup does not collect them while the database exists (they have permissions in it) or afterwards (it
only runs in the `pnpm test` tests). Measured on this machine: six more roles per complete run of the
walkthroughs, and no run removed them.

## Decision

The harness deletes what it creates, at three points (`apps/web/e2e/limpieza.ts`):

1. **Each walkthrough, on start** (`resetInstallation`), before emptying the tables. That removes what
   the previous one left, even if it failed halfway.
2. **`serve.ts`, before recreating the database**: whatever a run killed without cleanup left behind
   (hard Ctrl-C, dead process), which would otherwise be left with no database naming it.
3. **The end of the run** (`globalTeardown`), even if a walkthrough failed: it deletes everything and
   checks that no new roles remain. If any do, the run fails and names them.

**Deletion goes the app's way.** For each `connection` row that left a schema or role, the real store's
`dropConnection` is called, the same one the app uses when deleting a connection: it removes the schema,
permissions and role, and leaves the "no longer exists" mark so nothing recreates it. The rows have to
be read before emptying the tables: hence the order. Deleting a connection from the screen does not
exist yet (that is F6's): this is exactly what the app does internally on deletion, skipping nothing.

**What the store cannot name** (a role whose connection no longer has a row, e.g. because a walkthrough
emptied the tables midway) is deleted directly (`drop owned by` and `dropRoleIfExists`), and only if it
owns something in that installation's database. A role's name includes the database, so cleaning one
installation does not touch another's roles or those of the `pnpm test` tests.

### The check

`roles-antes.ts` (global setup) records which roles exist; `roles-despues.ts` (global teardown) deletes
and compares **by name**. It fails on a role that did not exist before and owns something only in the
walkthroughs' databases. It does not compare server-wide counts: another process's test file, on the
same server, creates and deletes its roles concurrently, and comparing numbers would fail through no
fault of the walkthroughs. With two consecutive runs, if each ends with what it started with, the second
ends like the first. Measured with deletion disconnected (the previous code): the run fails, listing the
six leftover roles.

### What is assumed, and what happens if it fails

- **Nobody uses the installation while it is cleaned.** Walkthroughs run one at a time and the turn
  (`e2e-con-turno.sh`) prevents two runs. Two concurrent cleanups were thought safe: the store takes its
  locks and `dropRoleIfExists` tolerates another process deleting the same role. **That was not true**:
  `drop owned by` on two roles of the same database touches the same catalog row and failed with
  `tuple concurrently updated`. Since [ADR 0115](0115-tests-that-do-not-depend-on-machine-speed-2.md)
  cleanups take a server lock and do not run concurrently. If an installation were still in use, at
  worst the app gets a permission error reading a deleted role and the walkthrough fails with a clear
  message: no data is lost, these are test databases.
- **A run killed without cleanup** leaves roles until the next startup (point 2). Until then they
  accumulate; nothing is lost.
- **Cleanup fails** (cannot connect, a role with permissions in another database): the walkthrough or
  teardown fails with an error naming the role.

## For the tasks that follow

- A walkthrough that creates something outside the app's tables (a schema, a role, a file in the S3
  service) has to delete it in `limpieza.ts`: whatever the harness does not delete, nobody will.
- Once the app can delete connections (F6), `limpieza.ts` can ask the app to do it instead of calling
  the store.
- A new walkthrough installation is added to `ALL_INSTALLATIONS` (`limpieza.ts`).
