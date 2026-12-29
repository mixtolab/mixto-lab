# 0071. The walks do not ask for a superuser

Date: 2026-11-20. Status: accepted, reviewed (see "Changes from the review").

Another pending item. Emptying the walks' database used `session_replication_role = replica`,
which only a superuser can change, and the guide did not say it.

## Decision

`resetInstallation` (`apps/web/e2e/db.ts`) empties inside a transaction: it turns off with
`alter table … disable trigger user` each table's own triggers (the insert-only one
of the audit log, that of dataset versions), does `truncate … restart identity
cascade` and turns them on again. That asks for being owner of the tables, not superuser. The
foreign key triggers belong to the system and are not touched. If something fails, the transaction
rolls back and the triggers are left as they were: they are never left off.

The first thing that transaction does is ask, in a single statement, for the `truncate` lock on
all the tables (`lock table … in access exclusive mode`). So an app transaction that
is halfway finishes first and the emptying waits for it (review, further below).

Emptying asks for no more than being owner of the tables. The whole walks ask for more than that of the
`FLOWS_ADMIN_DATABASE_URL` user: creating databases, creating roles, being owner of the database it
points to and seeing other accounts' queries (`pg_read_all_stats`). `docs/installation.md` says so,
with the statements to create it, and `apps/web/e2e/permisos.ts` checks it before the first
walk. (Corrected in the review: it said `CREATEDB` and `CREATEROLE` were enough.)

Aside: the particles card of `mixto-variantes.html` shows the static logo without WebGL,
like the other two.

## For the tasks that follow

- A new table with a trigger that blocks emptying is covered by itself (all user
  triggers are turned off). A system trigger that blocks `truncate` would have to be handled
  separately.
- A new walk that asks another permission of the `FLOWS_ADMIN_DATABASE_URL` user adds it
  in three places: `apps/web/e2e/permisos.ts`, `docs/installation.md` and the test
  `apps/web/src/e2e-permisos.test.ts`, which creates the role with the guide's statements.

## Changes from the review

A review after the merge (Fable 5.2, high effort, 2026-11-20), against Postgres 16.16. The other
change went into main without review; F1-1b was reviewed again per task. Two serious findings,
fixed here, each with a test that fails without the fix. The minor ones stay for an
issue.

### Serious: with the guide's permissions the walks do not pass

- **What was happening.** The guide, this ADR and the PR said that `CREATEDB` and `CREATEROLE`
  are enough for the walks' user, and the PR asserted the 70 walks with such a role. With a role
  `CREATEDB CREATEROLE`, `rolsuper = false`, and `~/.mixto/e2e-con-turno.sh`: 48 of 70 pass.
  11 fail and another 11 do not run.
- **What was missing**, adding one permission per run:
  - creating in the administration database: `crearFuente` does `create schema` there, and ten walk
    files fail in their `beforeAll` with `permission denied for database`. With that permission
    alone: 65 of 70;
  - being able to write in that database: `conexiones.spec.ts`, "una cuenta que puede escribir se
    advierte", uses the user itself as the account that writes, and with nothing to write to the
    connector says `not_detected`. Being owner of the database it passes;
  - seeing other accounts' queries: `activas()` looks for the query in `pg_stat_activity`, and
    without `pg_read_all_stats` another account's text arrives covered. Four walks of long
    queries fail: three stay waiting to see one, and that of the cap sees zero where it expects one. And
    one passes without looking: "cancelar desde el navegador corta la consulta en la fuente" waits to
    see zero, and sees zero always.
- **Why it is serious.** The PR asserts a run that cannot be reproduced, and the issue was precisely
  that the guide did not say what is needed: it still did not say it. Besides `e2e-con-turno.sh` loads
  `entorno-base.sh`, which overwrites `FLOWS_ADMIN_DATABASE_URL` with the `postgres` user: exporting another
  address before does not change with which user they run.
- **The fix.** The guide and `e2e/env.ts` say the four permissions and what each is for, with
  the statements to create the user. `apps/web/e2e/permisos.ts` checks them once, before the
  first walk (Playwright's `globalSetup`): if one is missing, nothing runs and it says which and
  what for. So a walk does not pass without looking because of a missing permission.
- **The test.** `apps/web/src/e2e-permisos.test.ts` creates a role with the guide's statements, without
  superuser, and with it creates a source, sees its query and empties a migrated installation: no
  rows or turned-off triggers are left, and the audit log still does not let itself be emptied. For a
  role that only creates databases and roles the check names what it is missing, and it does not see the source's
  query. With the previous emptying the same test fails with `permission denied to
  set parameter "session_replication_role"`: it also watches what the issue asked.
- **Run.** The 70 walks with the turn, three times: 70 of 70. The turn's script fixes the
  user (`postgres`) and the database (`postgres`), so they did not run with a user of another
  name: in the thread's Postgres `postgres` was left without superuser, with `CREATEDB`,
  `CREATEROLE`, member of `pg_read_all_stats` and owner of the database with `alter database … owner
  to`. The guide's statements, as they are, are run by the test. With the same user without being owner
  of the database or seeing activity: no walk runs and the message names both things.

### Serious: emptying cut off the app if it had a transaction halfway

- **What was happening.** Turning off a trigger takes on the table a lock that allows reading and does not allow
  writing, table by table, and only then `truncate` asks for its own, the strongest. An
  app transaction that had already read a table and then wrote to it (like the first
  start, which looks whether there are users and then creates one) stayed waiting for the emptying, and the
  emptying for it. Postgres cut off the app with `deadlock detected` (40P01). With the previous
  emptying that transaction finished and the emptying waited for it.
- **Measured**, the emptying against a transaction that reads a table and then writes:

  | Emptying           | Writes the same | Writes another, in one order | In the other order |
  | ------------------ | --------------- | ---------------------------- | ------------------ |
  | Before             | both finish     | the emptying fails           | both finish        |
  | The other change's | the app fails   | the emptying fails           | the app fails      |
  | The fixed one      | both finish     | the emptying fails           | both finish        |

- **Why it is serious.** It only worked if the app had nothing halfway at the moment of
  emptying, the robust way fitted and the PR did not say it. The walks empty with the app running, and what
  the previous walk left running (a long query, a load, the queue) is still there.
  In this review's runs it did not come to happen: no `deadlock detected` in Postgres's
  log in the five complete runs looked at.
- **The fix.** The emptying's transaction first asks, in a single statement, for the `truncate` lock
  on all the tables. While it waits for it, it holds nothing of the table the
  app is using, so the app finishes and the emptying goes on. It is left as before.
- **The test.** `apps/web/src/e2e-vaciado.test.ts`: a transaction reads `workspace`, the emptying
  starts and stays waiting for that table, and the transaction writes to it. Without the fix, the
  write ends with `deadlock detected`.
- **Remains, and is from before** (minor): an app transaction that touches two tables in
  the order opposite to that of the emptying's list. Postgres cuts off one of the two (in what was measured,
  the emptying), and that walk fails in its `beforeEach` with `deadlock detected`.

### What is assumed

- **That the app does not touch two tables in the order opposite to the emptying's while emptying.** If it
  happens, Postgres cuts off one of the two in a second: the walk fails in its `beforeEach`, or
  the app notes an error. The emptying's transaction rolls back whole: nothing is lost and
  the triggers are left on. It has been so from before.
- The permissions check looks at the role's attributes: it asks for being owner of the database. Whoever it
  would be the same for by another path (permission to create in the database and in a schema, without being owner) it tells
  that it is missing, and does not run. If this assumption fails nothing is lost: the walks do not start.
- The permissions test creates roles: `TEST_DATABASE_URL` has to be of a superuser, as in
  the control. If one day it is not, it fails on creating the first role, with Postgres's error.
- That test deletes on finishing its three roles and its two databases (`mixto_recorridos_*`, with a
  random name per run). If the process dies halfway, they stay in the test Postgres:
  they neither hinder another run nor keep anything that matters, but the cleanup of ADR 0053 does not
  know them. Adding them stays as a minor one.

### Checked without findings

- **Triggers are not left off.** On the already fixed emptying, cut off halfway in
  two ways, both with all triggers already off: closing its connection
  (`pg_terminate_backend`) while it waits in the `truncate`, and making that `truncate` fail
  (this one was left as a test, in `e2e-permisos.test.ts`). The rows are still there. With six emptyings at
  once on the same database: all six finish. And in the seven databases after three runs
  of the walks, one of them with failures. Always zero off. The emptying before the fix gave the same.
- **What is left outside the emptying.** The first start's turn (`mixto_turns`) keeps no
  rows. What the store leaves outside `public` (a schema per connection, its turn rows
  in `mixto_data_load` and its read role) carries the connection's identifier, which is a
  uuid and does not come from a sequence: a walk does not find another's. It accumulates until the
  following run, which makes the database anew; the roles do not go away. New tables
  of `public` come in by themselves, because the list comes from `pg_tables`.
- **The card without WebGL.** In Chromium with `--disable-3d-apis`, and also returning `null`
  from `getContext`: the card shows the logo and the console stays clean, also on passing the
  cursor and clicking. With WebGL, the same as before.
- **Nothing loosened.** The other change does not change any test or any deadline, and does not touch sensitive
  routes. Codex left no threads: its review failed because of quota.
