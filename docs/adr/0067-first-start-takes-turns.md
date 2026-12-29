# 0067. The turn of the first start

Date: 2026-11-20. Status: accepted, reviewed (boundary F1-1). Fix (N3). What is marked as a
proposal was not asked for.

## What was happening

`createFirstOwner` (`apps/web/src/server/setup.ts`) took `pg_advisory_xact_lock(7216530915)` before
looking whether there were already users, also with the start closed. A loose numbered lock belongs
to nobody: any session of the same database that repeats the number takes it, also a person's
query through the store (ADR 0033, ADR 0054). While they held it, each submission of the
`/setup` form waited, and each wait occupied a connection of the app's pool. It is the same defect another
change closed in the migrations.

## Decision

1. **The turn is a lock on a table without data, in a schema that is the app's alone:**
   `lock table "mixto_turns"."first_owner_turn" in exclusive mode`, taken inside the same
   transaction that creates the first user. The table never has rows; it exists to be taken.
   Migration `0028_turno_primer_arranque` (schema and table; without permissions for anyone else).
   - **Why not the `user` table**, which was what the issue said as an example, and is the first thing
     tried: it is in `public`, and any role that connects to the database can name it. Measured with a
     role without any permission: `prepare p as delete from "user"` (or `update`, or `select … for
     update`) takes `row exclusive` (or `row share`) on the table on analyzing the statement, before
     checking the permission, and holds it until its transaction ends. `exclusive` waits for that role. The
     materialization store does not let `prepare` through (only reads, ADR 0033), but another session
     with another role could, and the defect would go on: an outsider makes the
     form wait. There is a test of this (see "How it is tested").
   - **Why a schema of its own.** The same as the migrations journal (ADR 0054): a role without
     usage of the schema cannot name the table, so `lock table` in any mode, `prepare`
     of a write or of a `for update`, and `comment` fail by permission (42501) _before_ taking
     anything. A new schema gives nobody permissions by factory. The store's check
     (`isolation.ts`) looks at its role's permissions on tables outside its schema, not existence:
     a schema without permissions does not affect it (the store's suite stays green).
   - By its internal number functions such as `pg_relation_size(oid)` can be reached, which take a
     light lock (`access share`) while running and release it; `exclusive` does not clash with it. There is
     a test that it leaves nothing.
   - **What it blocks, while the transaction lasts:** only another first start. No other
     write of the app touches that table. Reads of `user` (the `/setup` page, signing
     in, the look below) keep working.
   - **Which writes on `user` it does not wait for, and why it does not matter.** The turn is not of `user`, so
     it holds back nobody who writes there. While the start is open there are no users, and the
     only ways to create one are `/setup` (this turn) and accepting an invitation, which requires an
     invitation, which requires a space and its owner: it does not exist before the first start. Open
     sign-up is off (`disableSignUp`, `auth.ts`).
2. **Before taking anything, it looks whether the start is already closed.** `hasAnyUser(db)` runs as a
   loose read, outside the transaction. With a user, it throws `not_found` (reason
   `setupClosed`) without opening a transaction or taking any lock beyond that statement's read.
   It is the normal case: the start closes once and stays closed.
3. **Inside the turn it looks again.** Two submissions at once pass the look of point 2 (the database
   is empty for both). The first takes the turn and creates; the second waits at `lock table`, and
   when the first commits, its second read (each statement sees what is already committed, in
   `read committed`) sees the user and responds "closed". A single first user is left. Without the
   turn, two submissions with different emails would create two owners: nothing in the database prevents it, and
   the unique email only stops the same email.
4. **The wait for the turn has no deadline of its own.** Whoever holds it is another submission of the same
   form (a transaction that lasts what it takes to compute the password) or whoever operates the
   database. Setting a `lock_timeout` would turn a legitimate wait into a random error; with the
   transaction cut, the database releases the turn by itself. Whatever deadlines the database already has hold.
5. **`createFirstOwner` receives a `DatabaseExecutor`** and not a `Database` (proposal, for the
   test): the only thing it uses is `transaction`, and so the test can give it an open transaction
   and look in `pg_locks` at what it took.
6. **No loose fixed-number lock in the product.** `scripts/check-advisory-locks.mjs`
   walks the code and SQL of `apps/`, `packages/` and `deploy/`, strips comments (a
   comment explaining why one is not used is not a use; it also knows that a regular
   expression like `/\/*$/` does not open a comment) and fails if it finds `pg_advisory_*`. Its
   test runs it (`scripts/check-advisory-locks.test.mjs`) on the whole repo, inside
   `node --test scripts/*.test.mjs`, which already runs in `pnpm test` and in CI: it does not touch `ci.yml`.
   It can also be run separately: `pnpm check:locks`.
   - It does not look at tests: their gates and contention cases are built by each test.
   - A single exception, written in the script with its reason: `packages/db/src/test-database-cleanup.ts`,
     test support that takes a key derived from the name of a test database (ADR 0053).
     There the script requires that the key arrive as a parameter (`$1`): a written number fails.
   - It is a text search, not an analysis: it does not see a `pg_advisory` built by joining pieces of
     text. Whoever builds it so does it on purpose, and review sees it.

## What is assumed

- **The app uses the same database account for migrating and for running** (`DATABASE_URL`, as
  `docs/installation.md` and the compose say): it owns the turn's table. If an installation runs with
  another account without permissions on that schema, the first start fails with 42501 and the form
  shows its generic error: nothing is created or lost.
- **Nobody with permissions on the schema takes the table from outside.** If they do (a superuser,
  whoever operates the database), the first start waits until they release it. It is whoever operates.
- **While the start is open, no other path creates users.** If one day another way of
  creating users without an invitation is added, that way has to take the same turn.
- **The previous version (fixed number) and this one (table) do not run at once.** The two turns do not
  exclude each other, and the number is not taken again: that would reopen another change (as in ADR
  0054). If in a database without users one submission reaches each version at once, both see the database
  empty and two owners are left, each with their space (measured in the "assumption" test; the
  different space and email allow it). Nothing is lost or mixed: whoever operates keeps one
  of the two accounts. What already rules for upgrading avoids it: stopping every instance with
  the previous code first (ADR 0064, "Upgrading requires stopping the previous instances first"), and
  here only a new installation counts, without users, upgraded just while someone
  fills in `/setup`.
- **Whoever holds the turn is alive and advancing, or died.** If the process is left stopped without dying
  (as in "What is left" of ADR 0054 and another change), the other submissions wait until whoever operates
  cuts that connection. It goes in "Remains open" of the PR.
- **If any of this fails**, the worst is a wait or a form error. Never two first
  users while the turn is respected.

## What it costs

- One more migration, one schema and one table without rows.
- A first start in progress makes the other submissions of that form wait. It lasts what it takes
  to compute a password.
- The test that looks at `pg_locks` inside an open transaction (instead of afterwards) exists
  because an error undoes what was taken: looking afterwards would see nothing.

## How it is tested

`apps/web/src/server/setup.test.ts`, with real connections to the test Postgres:

- With another session holding `pg_advisory_lock(7216530915)` and `pg_advisory_xact_lock(7216530915)`,
  the submission creates the first user without waiting; with the start already closed it responds "closed".
- Two submissions at once, each with its connection: the first stays inside with the turn taken, the
  test waits until `pg_locks` shows the second waiting for the turn (not a deadline) and then
  releases the first. One creates, the other responds "closed", and one user, one space and one
  membership are left. The previous test of two submissions with `Promise.allSettled` is also kept.
- With the start closed, the submission opens no transaction and, in `pg_locks`, holds nothing more than the
  read's `access share`.
- With the start open, what it takes is `exclusive` on the turn's table and no `advisory`.
- A role without permissions cannot take the turn in four modes, nor with `prepare` of a write or
  of a `for update`, nor with `comment`: all give 42501; by its internal number it reaches the size and
  leaves nothing taken.
- A role without permissions that leaves `user` and `workspace` taken with `prepare` (measured: it takes them) does not
  make the form wait. With the turn on `user`, this test fails.
- The assumption above, measured: a previous version and this one at once leave two owners.
- With the previous `setup.ts` (measured on the final file) five of the eleven fail: those that measure
  the new turn and that of the assumption.

`scripts/check-advisory-locks.test.mjs`: the repo has none; a comment does not count; a use
in a string, a template or SQL does, with its line; a regular expression with `/*` inside does not
swallow the rest; the support file passes with a key by parameter and fails with a number.

## For the tasks that follow

- Whoever adds another way of creating users without an invitation first takes
  `lock table "mixto_turns"."first_owner_turn" in exclusive mode` and looks again whether there are already
  users.
- Whoever needs a new turn puts it on a table of `mixto_turns` (new migration), never
  on a number or on a table of `public`: `pnpm check:locks` fails if a
  `pg_advisory_*` appears. If one is really needed in test support, it goes to `PERMITIDOS` with its
  reason, and its key comes from a parameter.
