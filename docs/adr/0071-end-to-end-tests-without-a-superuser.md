# 0071. The walkthroughs do not require a superuser

Phase and task: F1

Date: 2026-11-20. Status: accepted, reviewed (see "Changes from the review").

Another pending item. Emptying the walkthroughs' database used `session_replication_role = replica`,
which only a superuser can change, and the guide did not say so.

## Decision

`resetInstallation` (`apps/web/e2e/db.ts`) empties inside a transaction: it turns off with
`alter table … disable trigger user` each table's own triggers (the insert-only one of the audit log,
that of dataset versions), does `truncate … restart identity cascade` and turns them on again. That
requires owning the tables, not being a superuser. The foreign key triggers belong to the system and are
not touched. If something fails, the transaction rolls back and the triggers are left as they were: they
are never left disabled.

The first thing that transaction does is request, in a single statement, the `truncate` lock on all the
tables (`lock table … in access exclusive mode`). So an app transaction that is halfway through finishes
first while the emptying waits for it (review, below).

Emptying requires no more than owning the tables. The full walkthrough run requires more than that of
the `FLOWS_ADMIN_DATABASE_URL` user: creating databases, creating roles, being owner of the database it
points to and seeing other accounts' queries (`pg_read_all_stats`). `docs/installation.md` says so, with
the statements to create it, and `apps/web/e2e/permisos.ts` checks it before the first walkthrough.
(Corrected in the review: it said `CREATEDB` and `CREATEROLE` were enough.)

Aside: the particles card of `mixto-variantes.html` shows the static logo without WebGL,
like the other two.

## For the tasks that follow

- A new table with a trigger that blocks emptying is covered by itself (all user
  triggers are turned off). A system trigger that blocks `truncate` would have to be handled
  separately.
- A new walkthrough that requires another permission of the `FLOWS_ADMIN_DATABASE_URL` user adds it in
  three places: `apps/web/e2e/permisos.ts`, `docs/installation.md` and the test
  `apps/web/src/e2e-permisos.test.ts`, which creates the role with the guide's statements.

## Changes from the review

A review after the merge (Fable 5.2, high effort, 2026-11-20), against Postgres 16.16. The other change
went into main without review; F1-1b was reviewed again task by task. Two serious findings, fixed here,
each with a test that fails without the fix. The minor ones stay for an issue.

### Serious: with the guide's permissions the walkthroughs do not pass

- **What was happening.** The guide, this ADR and the PR said that `CREATEDB` and `CREATEROLE` are
  enough for the walkthroughs' user, and the PR reported all 70 walkthroughs passing with such a role.
  With a role `CREATEDB CREATEROLE`, `rolsuper = false`, and `~/.mixto/e2e-con-turno.sh`: 48 of 70 pass.
  11 fail and another 11 do not run.
- **What was missing**, adding one permission per run:
  - creating in the administration database: `crearFuente` does `create schema` there, and ten
    walkthrough files fail in their `beforeAll` with `permission denied for database`. With that
    permission alone: 65 of 70;
  - being able to write to that database: `conexiones.spec.ts`, "una cuenta que puede escribir se
    advierte", uses the user itself as the account that writes, and with nothing to write to the
    connector says `not_detected`. As owner of the database it passes;
  - seeing other accounts' queries: `activas()` looks for the query in `pg_stat_activity`, and without
    `pg_read_all_stats` another account's query text comes back hidden. Four long-query walkthroughs
    fail: three keep waiting to see one, and the cap one sees zero where it expects one. And one passes
    without really checking: "cancelar desde el navegador corta la consulta en la fuente" waits to see
    zero, and always sees zero.
- **Why it is serious.** The PR reports a run that cannot be reproduced, and the issue was precisely
  that the guide did not say what is needed: it still did not say it. Also, `e2e-con-turno.sh` loads
  `entorno-base.sh`, which overwrites `FLOWS_ADMIN_DATABASE_URL` with the `postgres` user: exporting
  another address before does not change which user they run as.
- **The fix.** The guide and `e2e/env.ts` say the four permissions and what each is for, with the
  statements to create the user. `apps/web/e2e/permisos.ts` checks them once, before the first
  walkthrough (Playwright's `globalSetup`): if one is missing, nothing runs and it says which and what
  for. That way no walkthrough passes without really checking for lack of a permission.
- **The test.** `apps/web/src/e2e-permisos.test.ts` creates a role with the guide's statements, without
  superuser, and with it creates a source, sees its query and empties a migrated installation: no rows
  or disabled triggers are left, and the audit log still cannot be emptied. For a role that can only
  create databases and roles, the check names what it is missing, and that role does not see the
  source's query. With the previous emptying the same test fails with
  `permission denied to set parameter "session_replication_role"`: it also covers what the issue asked
  for.
- **Run.** The 70 walkthroughs with the turn, three times: 70 of 70. The turn's script fixes the user
  (`postgres`) and the database (`postgres`), so they did not run with a differently named user: in the
  thread's Postgres `postgres` was left without superuser, with `CREATEDB`, `CREATEROLE`, member of
  `pg_read_all_stats` and owner of the database with `alter database … owner to`. The guide's
  statements, as they are, are run by the test. With the same user without being owner of the database
  or seeing activity: no walkthrough runs and the message names both things.

### Serious: emptying cut off the app if it had a transaction in progress

- **What was happening.** Disabling a trigger takes a lock on the table that allows reads but not
  writes, table by table, and only then does `truncate` request its own, the strongest. An app
  transaction that had already read a table and then wrote to it (like the first start, which checks
  whether there are users and then creates one) ended up waiting for the emptying, and the emptying for
  it. Postgres killed the app's transaction with `deadlock detected` (40P01). With the previous emptying
  that transaction finished while the emptying waited for it.
- **Measured**, the emptying against a transaction that reads a table and then writes:

  | Emptying           | Writes the same | Writes another, in one order | In the other order |
  | ------------------ | --------------- | ---------------------------- | ------------------ |
  | Before             | both finish     | the emptying fails           | both finish        |
  | The other change's | the app fails   | the emptying fails           | the app fails      |
  | The fixed one      | both finish     | the emptying fails           | both finish        |

- **Why it is serious.** It only worked if the app had nothing in progress at the moment of emptying, a
  robust fix was possible and the PR did not say so. The walkthroughs empty with the app running, and
  whatever the previous walkthrough left running (a long query, a load, the queue) is still there. It
  never happened in this review's runs: no `deadlock detected` in Postgres's log in the five complete
  runs looked at.
- **The fix.** The emptying's transaction first requests, in a single statement, for the `truncate` lock
  on all the tables. While it waits, it holds nothing on the table the app is using, so the app finishes
  and the emptying proceeds. The behavior is as before.
- **The test.** `apps/web/src/e2e-vaciado.test.ts`: a transaction reads `workspace`, the emptying
  starts and stays waiting for that table, and the transaction writes to it. Without the fix, the
  write ends with `deadlock detected`.
- **Still open, and predates this** (minor): an app transaction that touches two tables in the order
  opposite to that of the emptying's list. Postgres cuts off one of the two (in what was measured, the
  emptying), and that walkthrough fails in its `beforeEach` with `deadlock detected`.

### What is assumed

- **That the app does not touch two tables in the reverse of the emptying's order while emptying is
  running.** If it does, Postgres kills one of the two within a second: the walkthrough fails in its
  `beforeEach`, or the app logs an error. The emptying's transaction rolls back whole: nothing is lost
  and the triggers are left enabled. This predates the change.
- The permissions check looks at the role's attributes: it asks for being owner of the database. An
  account that would have the same abilities by another route (permission to create in the database and
  in a schema, without being owner) is told it is missing, and nothing runs. If this assumption fails
  nothing is lost: the walkthroughs do not start.
- The permissions test creates roles: `TEST_DATABASE_URL` has to be of a superuser, as in the control.
  If one day it is not, it fails when creating the first role, with Postgres's error.
- That test deletes on finishing its three roles and its two databases (`mixto_recorridos_*`, with a
  random name per run). If the process dies halfway, they stay in the test Postgres: they neither get in
  another run's way nor hold anything that matters, but ADR 0053's cleanup does not know about them.
  Adding them is left as a minor one.

### Checked without findings

- **Triggers are not left disabled.** On the already fixed emptying, cut off halfway in two ways, both
  with all triggers already off: closing its connection (`pg_terminate_backend`) while it waits in the
  `truncate`, and making that `truncate` fail (this one was left as a test, in `e2e-permisos.test.ts`).
  The rows are still there. With six emptyings at once on the same database: all six finish. And in the
  seven databases after three runs of the walks, one of them with failures. Always zero off. The
  emptying before the fix gave the same.
- **What is left outside the emptying.** The first start's turn table (`mixto_turns`) keeps no rows.
  What the store leaves outside `public` (a schema per connection, its turn rows in `mixto_data_load`
  and its read role) carries the connection's identifier, which is a uuid and does not come from a
  sequence: a walkthrough never finds another's. It accumulates until the next run, which recreates the
  database; the roles do not go away. New tables in `public` are included automatically, because the
  list comes from `pg_tables`.
- **The card without WebGL.** In Chromium with `--disable-3d-apis`, and also returning `null` from
  `getContext`: the card shows the logo and the console stays clean, including on hover and click. With
  WebGL, the same as before.
- **Nothing was loosened.** The other change does not change any test or any deadline, and does not
  touch sensitive routes. Codex left no threads: its review failed because of quota.
