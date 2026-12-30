# 0053. Cleanup of orphan test databases and roles

Phase and task: F1

Date: 2026-11-19. Status: accepted, reviewed. Fix (cleanup after another change). Anything marked as a
proposal was not requested.

## What was happening

A test run cut off midway (Ctrl-C, a dead process, a machine that turns off) leaves in the test Postgres
the `mixto_test_*` databases of its files and the `mixto_reader_*` roles the store created. Roles belong
to the whole server, not to a database: dropping the database does not take them with it. Over time, the
test server accumulates hundreds of them.

Cleaning them up seems easy, but everything is shared. `pnpm test` runs several packages at once and
Vitest several files at once, all against the same server, and `mixto_reader_` is also the prefix of the
app's real read roles (ADR 0033). Deleting a database or a role another run is using breaks it.

## Decision

**Who keeps track of what is in use is Postgres**, not a process number or the machine's name. A process
number is reused, and tests may run in a different container from the one running Postgres: the number
means nothing there.

### Databases: a session lock of the owner

- Each test process opens a connection of its own to the administration database (that of
  `TEST_DATABASE_URL`) and keeps it while it has databases (`test-database-owner.ts`).
- **Before** `create database`, it takes a session lock for the database on that connection
  (`pg_try_advisory_lock`, with a key that comes from the name). So there is no instant in which the
  database exists without an owner. It releases it after deleting it.
- The cleanup (`test-database-cleanup.ts`), with **another** connection, deletes a database only if it
  manages to take its lock. If the owner died, Postgres released the lock by itself, however it died.
  The cleanup never runs on an owner's connection: a session lock can be taken again from the same
  session, and it would delete the process's own live databases.
- New databases carry a mark in the name (`mixto_test_owned_<hora>_<aleatorio>`). It says that its owner
  took the lock before creating them. Those from before this change (`mixto_test_<hora>_<número>`) have
  no lock, and there is no way to know whether they are in use: **they are deleted only if the time in
  their name is more than 24 hours old**, without `force` and only if nobody is connected to them. It is
  a patch with a date (see "Changes from the review"). A `mixto_test_*` database with another format is
  not touched.

### What happens if two names fall on the same key

The key is two 32-bit integers (one fixed, the other comes from a hash of the name), so two
names may coincide. The error is always on the safe side:

- **The cleanup** does not manage to take the key and skips the database. It stays undeleted until the other
  name is released.
- **Whoever creates** a database and does not manage to take the key of a new name (because someone else
  holds it) uses `try` and does not wait: it chooses another name, up to 5 times. **Proposal, a change
  over the task**, which said `pg_advisory_lock`: waiting would leave a test file hung until its
  deadline behind another that has nothing to do with it. The only thing lost is a name.

### Roles: what the server knows of their permissions

A `mixto_reader_*` role is orphaned when it has no row of its own in `pg_shdepend` (no permissions, not
owner of anything, no memberships) in any database. The cleanup reads it with a single query that joins
`pg_roles` and `pg_shdepend`, so it sees the role and its rows with the same snapshot of the catalog,
and deletes it with `drop role`. If between the read and the deletion the role gained permissions, the
server itself rejects the deletion (`2BP01`) and the cleanup leaves it alone. Only roles with that
prefix are touched.

This holds as long as **everyone who creates a `mixto_reader_*` role gives it something of its own in
the same transaction, and nobody leaves it with nothing while it is alive**. The store already does so
(`prepare` creates the role, the schema, the usage permission and, if needed, the connect one in one
transaction). Two tests broke the rule, and were changed (they are changed tests in
`packages/platform/src/materialization/`, a sensitive route; they loosen no check):

- `reader-pool.test.ts` created the bare role and gave it to the pool. Such a role has 0 rows in
  `pg_shdepend`, so the cleanup of another test file, running at the same time, would have deleted it in
  the middle of the test. Now it creates it with its connect permission, in a single statement.
- `postgres.test.ts`, "vuelve a dar los permisos que pierde una restauración", deliberately strips the
  role of its permissions on the schema and then prepares the space again. In between, the role is left
  with nothing of its own, because the connect permission comes from `public` and the store does not
  give it. Now the test explicitly gives it the connect permission before removing the others, which is
  not what the test is about.

If one day someone creates or leaves a role of that prefix with nothing of its own, the cleanup may delete it.

### A Postgres race that had to be closed

Measured: two `drop role if exists` on the same role at once, from two connections, make the second fail
with `XX000 could not find tuple for role` (300 of 300 rounds), even though the role exists only once.
Four test files did `test.drop()` and then `drop role if exists` for their roles. In that gap the role
is already orphaned, and another file's cleanup could drop it first and make someone else's `afterAll`
fail. It was closed on three sides:

1. **`drop()` deletes the read roles that had something in its database**, right after deleting it. The
   `drop role if exists` that follow in those tests no longer find anything. (**Proposal**: not
   requested, but it removes the source of orphaned roles rather than only cleaning them up.) A role
   that still has something in another database stays (`2BP01`).
2. `dropRoleIfExists` tolerates the race: if it fails with `XX000` and the role no longer exists, it
   counts as deleted. `drop()` and the cleanup use it.
3. Between two cleanups, each role is taken with its own lock (`pg_try_advisory_lock`): only one
   deletes it and the others skip it.

### One cleanup per process, without failing tests

It runs once per process and per server, before creating the first database. What no longer exists or
gained something new is skipped without failing (`drop ... if exists`, `2BP01`). What it cannot delete
is logged as a warning on the error output; cleanup is hygiene, not a test. It is only used from
`createTestDatabase`, through the same `TEST_DATABASE_URL` path, never against the app's database.

Nor does it wait indefinitely for anyone: its session carries a `lock_timeout` of 1 s, and what another
session has taken is skipped and left for the next cleanup (see "Changes from the review").

### What is assumed, and what happens if it fails

- **All the processes that share a server use the same administration database**, because
  session locks are per database. If a run uses another, the first one's cleanup would not see its
  locks. The cleanup detects it (it recognizes the owners' connections by their application
  name, `mixto-test-owner`, that are in another database) and touches no databases. It does not detect it if the
  user cannot see others' connections (without superuser). The worst that happens: a live test
  database is deleted and that test fails with a clear error. The app's database is never touched.
- **The owner's connection can be lost** (network cut, a `pg_terminate_backend`). Then Postgres releases
  its locks. The owner takes them again the next time it uses the connection (`ensureOwner`), and the
  connection has `keepAlive` so a cut between containers is noticed. In the gap, someone else's cleanup
  could delete a live database: the test fails with a clear error; no data of anyone is lost or
  corrupted, because they are test databases.
- **A read role without any permission on a live database.** The store does not leave it that way (the
  role and its permissions are created in one transaction, and `dropWorkspace` deletes the role along
  with the schema), but if someone removes its schema by hand, the role is seen as orphan. If the test
  server were also an app's, and that app prepared the space right while a cleanup runs, its
  `alter role` would fail and that preparation would return `cannot_prepare`; the next would find the
  role already deleted and create it again. No data is lost: the read role saves no data, only
  permissions.

## Connections

The owner's connection is one more per test process with databases, and counts against the cap of ADR
0045 (100 connections, 3 reserved). It replaces the ones `create` and `drop` opened for an instant each
time, and closes when the process releases its last database. The cleanup opens another connection for
a few milliseconds, once per process. The peak measured with this change is in ADR
0045's table.

## For the tasks that follow

- All code (product or test) that creates a `mixto_reader_*` role must give it something of its own in the
  same transaction. A bare role is seen as orphan.
- Whoever deletes `mixto_reader_*` roles in a test must use `dropRoleIfExists` (from
  `@mixto/db/testing`), not a bare `drop role if exists`: two deletions at
  once fail with `XX000`. Today `drop()` deletes them earlier and those left in the tests do
  nothing.
- Test databases are created with `createTestDatabase`, which takes the lock before creating them. A
  `mixto_test_*` database made by hand, without a lock, is seen as orphan if its name carries the mark
  `owned`, and if it does not it is deleted after 24 hours. If a test needs a database of its own, let it
  use another prefix.
- When no database with the old name is left on any test server (24 hours after this change goes in),
  the 24-hour rule and the expression of the old format are removed. It is a dated patch and needs its
  own issue (see "Changes from the review").

## Changes from the review

Reviewed in another session, with Fable 5.2 and high effort, on 2026-11-19, before going into main: the
PR touches two tests of a sensitive route (`packages/platform/src/materialization/`). The fixes
go in the PR "Fix, review", on the task's branch.
`test-database.ts` was not touched.

### What was confirmed

- **A live database is never seen without an owner.** A probe that deletes nothing took, in a loop, the lock
  of each `mixto_test_owned_*` database during the 945 tests of `apps/web`: in 226,570 reads there
  was no database that existed with its lock free. The lock is taken before `create
  database` and released after `drop database`.
- **A live role is never seen without permissions.** The store creates the role and gives it usage of its schema in
  a single transaction, and deletes it along with the schema in another. A watcher that deletes nothing looked
  nonstop at the `mixto_reader_*` roles during the tests of `@mixto/platform` (248) and of
  `apps/web` (945), noting in which database each had permissions. It saw 150 roles without any row
  in `pg_shdepend` (108 and 42), and all 150 with their database already deleted: none was born without permissions or
  was left without them with its database alive. In another pass, none got permissions again or had an
  open session. With someone else's cleanup running in a loop alongside (1942 and 6472 rounds), both
  suites pass whole.
- **What truly protects a role with permissions is the server.** Even if the cleanup tried
  to delete all the roles of the prefix, `drop role` rejects (`2BP01`) the one that has something, and a
  half-finished transaction that is giving it a permission holds it until it ends. The query's filter by
  `pg_shdepend` avoids the attempt; it is not what gives the guarantee.
- **The two tests of the sensitive route loosen nothing.** `reader-pool.test.ts` and
  `postgres.test.ts` only give the role the connect permission it already had through `public`. No
  test of those files removes that permission or depends on its being missing.
- **Two `drop role` at once and a cleanup that fails.** `dropRoleIfExists` only withstands the `XX000`
  if the role no longer exists. A cleanup that cannot connect or fails halfway leaves a warning and
  `createTestDatabase` goes on.
- **The connection peak.** Three runs of `TURBO_FORCE=true pnpm test` with the review's fixes, all three
  green: a peak of 48, 58 and 58 client connections, with 17 to 19 of owners. It stays at least 39 below
  the limit of 97. The cleanup's connection closes before opening the owner's, so it does not add to the
  peak.
- `poolMax` is no longer in `createTestDatabase`, and ADR 0045 says what `dbfb65e` changed
  (checked against the commit).

### Serious ones, fixed

Each with a test in `test-database-cleanup.test.ts` that fails without the fix. Two new
branches have no test of their own: the cap of three expired waits and the server's `55006`
rejection (the test of the old database in use goes through the prior query, not the rejection).

1. **No test demonstrated the done criterion.** "The next run deletes them" was tested by calling the
   cleanup by hand. Removing the call to the cleanup from `createTestDatabase`, the 101 tests of
   `@mixto/db` stayed green. New test: a process leaves an orphan database and role and another process,
   which only creates its database and deletes it (mode `next` of the test child), deletes them. Nobody
   calls the cleanup on their own.
2. **The cleanup could end up waiting indefinitely**, and with it the test file that called it. A
   `mixto_reader_*` role without permissions and another session's open transaction on it (`alter role`,
   or an unfinished `grant`) left the cleanup's `drop role` waiting for the lock as long as that
   transaction lasted, inside a `beforeAll` with a 30 s deadline. Now the cleanup's session carries a
   `lock_timeout` of 1 s: what is taken is skipped (`55P03`) and left for the next. After three expired
   waits, that cleanup stops trying, so the most it adds is some 3 s. If the deadline expires needlessly
   with the machine loaded, the only thing that happens is that an orphan waits for the next cleanup.
3. **The 24-hour rule could delete a database in use.** A database with the old name more than 24 hours
   old was deleted with `force`, which cuts open connections. Reproduced: with a connection open to it,
   the database was deleted and the connection died. Now those databases are deleted without `force` and
   only if nobody is connected: the cleanup looks first, and if someone comes in between that query and
   the deletion, the server rejects it (`55006`, after waiting 5 s) and the database stays. **It is
   still a dated patch:** an old database with nobody connected at that instant is deleted anyway,
   because there is no lock to consult about it. The robust way (the lock) already holds for all new
   databases. It is retired when no database with the old name is left on any test server, 24 hours
   after this change goes into main: issue yet to be opened.
4. **A test failed when another cleanup ran at the same time**, which is normal in `pnpm test`. "Si otra
   sesión tiene la llave del nombre…" created the database with the `owned` mark before taking its lock.
   In that gap another file's cleanup saw it orphan and deleted it: with someone else's cleanup in a
   loop it failed 3 of 5 runs. Now it takes the lock before creating the database, like the real owner.
   With the same loop, 20 of 20 green.

### Serious without code to fix: a PR claim that does not reproduce at the head

By the review's table it counts as serious. The PR says that without looking at the role's permissions two tests fail. Removing from the query of
`cleanRoles` the filter by `pg_shdepend`, the file's 16 tests pass: the server's `2BP01`
makes the cleanup skip the role. There is nothing to fix in the code, because the
protection is the server's; the filter has no test of its own and does not need it. The other
two mutations do make tests fail (6 without the cleanup and 5 without looking at the lock, against the 7 and
6 the PR says).

### Minor ones, not fixed here

- The cleanup's report counts as deleted a database its owner deleted between the read and the
  lock (the `drop … if exists` did nothing). It only affects the report.
- When the owner's connection is lost, the locks are taken again only on using it
  again, which may be at the end of the file. Reconnecting as soon as the cut is noticed would shrink the gap
  this ADR already declares.
- Nine places in the tests still have a bare `drop role if exists` after `drop()`, against
  what this ADR asks in "For the tasks that follow". Today they do nothing, because `drop()` already
  deleted the role.
- Deleting an orphan database takes some 110 ms (60 databases, 6.7 s), inside the `beforeAll` of the
  caller. With some 250 accumulated the 30 s deadline would expire. Today no test server has
  leftovers.
- In ADR 0045, the two new rows of the review's table ended up outside the table, without
  their list's indentation, and the following paragraph lost its own.

## Changes

### 2026-11-20: the 24-hour rule and the old name were removed

What was decided above does not change. Removed from `test-database-cleanup.ts`:

- The 24-hour rule (`LEGACY_MAX_AGE_MS`) and all reading of the time in the name.
- The expression of the old format (`mixto_test_<hora>_<número>`), the deletion without `force` for those
  databases and the option `now` of `cleanOrphanTestResources`, which only served to measure that age.

**Why it can be done now.** The change to the lock went into main on 19-Nov-2026, and the deadline
this ADR set was 24 hours. Since then every new database carries the `owned` mark and its lock,
so no run with the previous code can be alive.

**What happens with a database with the old name that appears.** The cleanup ignores it: it does not delete it, does not
count it as skipped and does not fail because of it. It may come from a test Postgres restored from an
old copy. It is removed by hand: `drop database "mixto_test_<hora>_<número>" with (force)`, only
if it is known that nobody uses it.

### For the tasks that follow (from this change)

- A `mixto_test_*` database without the `owned` mark is not this cleanup's. A time rule is not
  added again: if another format is needed, it has to bring its lock.
