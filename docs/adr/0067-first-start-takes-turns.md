# 0067. First start takes turns

Phase and task: F1

Date: 2026-11-20. Status: accepted, reviewed (boundary F1-1). Fix (N3). Anything marked as a proposal
was not requested.

## What was happening

`createFirstOwner` (`apps/web/src/server/setup.ts`) took `pg_advisory_xact_lock(7216530915)` before
checking whether there were already users, even with the start closed. A bare numbered lock belongs to
nobody: any session of the same database that repeats the number takes it, also a person's query through
the store (ADR 0033, ADR 0054). While they held it, every submission of the `/setup` form waited, and
each wait tied up a connection from the app's pool. It is the same defect another change closed for
migrations.

## Decision

1. **The turn is a lock on a table without data, in a schema that is the app's alone:**
   `lock table "mixto_turns"."first_owner_turn" in exclusive mode`, taken inside the same transaction
   that creates the first user. The table never has rows; it exists to be locked. Migration
   `0028_turno_primer_arranque` (schema and table; with no permissions for anyone else).
   - **Why not the `user` table**, which the issue gave as an example and was the first thing tried: it
     is in `public`, and any role that connects to the database can name it. Measured with a role
     without any permission: `prepare p as delete from "user"` (or `update`, or `select … for update`)
     takes `row exclusive` (or `row share`) on the table when analyzing the statement, before checking
     permissions, and holds it until its transaction ends. `exclusive` waits for that role. The
     materialization store does not let `prepare` through (only reads, ADR 0033), but another session
     with another role could, and the defect would persist: an outsider could make the form wait. There
     is a test of this (see "How it is tested").
   - **Why a schema of its own.** The same as the migrations journal (ADR 0054): a role without usage
     rights on the schema cannot name the table, so `lock table` in any mode, `prepare` of a write or of
     a `for update`, and `comment` fail by permission (42501) _before_ taking anything. A new schema
     grants nobody permissions by default. The store's check (`isolation.ts`) looks at its role's
     permissions on tables outside its schema, not at their existence: a schema without permissions does
     not affect it (the store's suite stays green).
   - Functions such as `pg_relation_size(oid)` can reach it through its internal number; they take a
     light lock (`access share`) while running and release it; `exclusive` does not clash with it. There
     is a test that it leaves nothing.
   - **What it blocks, while the transaction lasts:** only another first start. No other app write
     touches that table. Reads of `user` (the `/setup` page, signing in, the check below) keep working.
   - **Which writes to `user` it does not wait for, and why that does not matter.** The turn is not on
     `user`, so it holds back nobody who writes there. While the start is open there are no users, and
     the only ways to create one are `/setup` (this turn) and accepting an invitation, which requires an
     invitation, which requires a space and its owner: none exists before the first start. Open sign-up
     is off (`disableSignUp`, `auth.ts`).
2. **Before taking anything, it checks whether the start is already closed.** `hasAnyUser(db)` runs as a
   bare read, outside the transaction. With a user, it throws `not_found` (reason `setupClosed`) without
   opening a transaction or taking any lock beyond that statement's read. This is the normal case: the
   start closes once and stays closed.
3. **Inside the turn it checks again.** Two simultaneous submissions both pass the check of point 2 (the
   database is empty for both). The first takes the turn and creates; the second waits at `lock table`,
   and when the first commits, its second read (each statement sees what is already committed, in
   `read committed`) sees the user and responds "closed". Only one first user is left. Without the turn,
   two submissions with different emails would create two owners: nothing in the database prevents it,
   and the unique email constraint only stops the same email.
4. **The wait for the turn has no deadline of its own.** Whoever holds it is another submission of the
   same form (a transaction that lasts as long as computing the password takes) or the database
   operator. Setting a `lock_timeout` would turn a legitimate wait into a random error; if the
   transaction is cut off, the database releases the turn on its own. Whatever deadlines the database
   already has still apply.
5. **`createFirstOwner` receives a `DatabaseExecutor`** and not a `Database` (proposal, for the test):
   the only thing it uses is `transaction`, so the test can give it an open transaction and check in
   `pg_locks` what it took.
6. **No bare fixed-number lock in the product.** `scripts/check-advisory-locks.mjs` walks the code and
   SQL of `apps/`, `packages/` and `deploy/`, strips comments (a comment explaining why one is not used
   is not a use; it also knows that a regular expression like `/\/*$/` does not open a comment) and
   fails if it finds `pg_advisory_*`. Its test runs it (`scripts/check-advisory-locks.test.mjs`) on the
   whole repo, inside `node --test scripts/*.test.mjs`, which already runs in `pnpm test` and in CI: it
   does not touch `ci.yml`. It can also be run separately: `pnpm check:locks`.
   - It does not check tests: each test builds its own gates and contention cases.
   - A single exception, written in the script with its reason:
     `packages/db/src/test-database-cleanup.ts`, test support that takes a key derived from the name of
     a test database (ADR 0053). There the script requires the key to arrive as a parameter (`$1`): a
     written number fails.
   - It is a text search, not an analysis: it does not see a `pg_advisory` built by concatenating pieces
     of text. Anyone who builds it that way does so on purpose, and review will catch it.

## What is assumed

- **The app uses the same database account for migrating and for running** (`DATABASE_URL`, as
  `docs/installation.md` and the compose say): it owns the turn's table. If an installation runs with a
  different account that lacks permissions on that schema, the first start fails with 42501 and the form
  shows its generic error: nothing is created or lost.
- **Nobody with permissions on the schema locks the table from outside.** If someone does (a superuser,
  the database operator), the first start waits until they release it. That is the operator's doing.
- **While the start is open, no other path creates users.** If another way of creating users without an
  invitation is ever added, it has to take the same turn.
- **The previous version (fixed number) and this one (table) do not run at the same time.** The two
  turns do not exclude each other, and the number is not taken again: that would reopen another change
  (as in ADR 0054). If in a database with no users one submission reaches each version at the same time,
  both see the database empty and two owners are left, each with their own space (measured in the
  "assumption" test; the different space and email allow it). Nothing is lost or mixed: whoever operates
  keeps one of the two accounts. The upgrade rule already prevents it: stop every instance running the
  previous code first (ADR 0064, "Upgrading requires stopping the previous instances first"), and this
  only matters for a new installation, with no users, upgraded at the exact moment someone is filling in
  `/setup`.
- **Whoever holds the turn is either alive and making progress, or dead.** If the process stays stopped
  without dying (as in "What is left" of ADR 0054 and another change), the other submissions wait until
  the operator cuts that connection. It goes in "Remains open" of the PR.
- **If any of this fails**, the worst case is a wait or a form error. Never two first users, as long as
  the turn is respected.

## What it costs

- One more migration, one schema and one table without rows.
- A first start in progress makes other submissions of that form wait. It lasts as long as computing a
  password.
- The test that looks at `pg_locks` inside an open transaction (instead of afterwards) exists because an
  error rolls back what was taken: looking afterwards would show nothing.

## How it is tested

`apps/web/src/server/setup.test.ts`, with real connections to the test Postgres:

- With another session holding `pg_advisory_lock(7216530915)` and `pg_advisory_xact_lock(7216530915)`,
  the submission creates the first user without waiting; with the start already closed it responds
  "closed".
- Two simultaneous submissions, each with its own connection: the first stays inside holding the turn,
  the test waits until `pg_locks` shows the second waiting for the turn (not a fixed delay) and then
  releases the first. One creates, the other responds "closed", and one user, one space and one
  membership are left. The previous test with two submissions via `Promise.allSettled` is also kept.
- With the start closed, the submission opens no transaction and, in `pg_locks`, holds nothing beyond
  the read's `access share`.
- With the start open, what it takes is `exclusive` on the turn's table and no `advisory`.
- A role without permissions cannot take the turn in four modes, nor with `prepare` of a write or of a
  `for update`, nor with `comment`: all give 42501; through its internal number it can read the size and
  leaves nothing locked.
- A role without permissions that leaves `user` and `workspace` locked with `prepare` (measured: it does
  lock them) does not make the form wait. With the turn on `user`, this test would fail.
- The assumption above, measured: a previous version and this one at the same time leave two owners.
- With the previous `setup.ts` (measured on the final file) five of the eleven fail: the ones that
  measure the new turn and the assumption one.

`scripts/check-advisory-locks.test.mjs`: the repo has none; a comment does not count; a use in a string,
a template or SQL does, with its line; a regular expression containing `/*` does not swallow the rest;
the support file passes with a key passed as a parameter and fails with a number.

## For the tasks that follow

- Whoever adds another way of creating users without an invitation must first take
  `lock table "mixto_turns"."first_owner_turn" in exclusive mode` and check again whether there are
  already users.
- Whoever needs a new turn puts it on a table in `mixto_turns` (new migration), never on a number or on
  a table in `public`: `pnpm check:locks` fails if a `pg_advisory_*` appears. If one is really needed in
  test support, it goes in `PERMITIDOS` with its reason, and its key comes from a parameter.
