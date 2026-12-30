# 0180. Creating the migrations journal is decided by what was left

Phase and task: Fix

Date: 2026-11-26. Status: accepted, reviewed. Fix. The rule lives in
`packages/db/src/migrate-create.ts` (`createUnlessPresent`), and it is used by `ensureJournal` in
`packages/db/src/migrate.ts` and `createStoreTables` in
`packages/platform/src/materialization/postgres.ts`. The two are sensitive paths (the migrations
and their lock; the store with an isolated role). It adds a note to ADR 0054, point 3.

## What was happening

On an empty database, `runMigrations` creates the `drizzle` schema and the journal
(`drizzle.__drizzle_migrations`) before taking the turn, with `if not exists` (ADR 0054, point 3).
If another instance creates them at once, the database answers with an error to the one that arrives second. The
code repeated the statement only if the error was 23505, 42P06 or 42P07. Sometimes another arrives:
`type "__drizzle_migrations" already exists` (42710), and that instance did not start. It was seen by the
test «varias instancias pueden migrar a la vez sobre una base vacía» with the machine loaded.

**Why 42710 comes out.** Creating a table looks first whether its name is taken and afterwards whether
that of its row type is. If the other creation is committed right between the two looks, the first
passes and the second collides. The gap lasts what the server takes between two lookups in its cache:
with the machine free it almost never falls there, with the machine loaded it does. Which error arrives depends on at
which step of the creation one catches up with the other: 23505 if it waits for it on an index of the catalog, 42P07
if it sees the table, 42710 if it sees the type and not the table, 42P06 if it sees the schema.

## Decision

1. **It is decided by what was left and not by the error code.** If creating the schema or the journal
   fails, the database is asked whether it is already there (`to_regnamespace`, `to_regclass`, in a new
   statement). If it is, another instance created it and it goes on. If it is not, the failure is another and is returned
   as is. There is no longer a list of codes or retries.
2. **Why it is enough.** Each statement goes alone, outside a transaction: it creates everything (the table, its type,
   its sequence, its index) or nothing. And the database answers with one of those errors only when the other
   creation was already committed: if the other has not committed yet, one's own waits on the catalog
   index; if the other is rolled back, one's own goes on without error. So, when the question is asked, what the
   other did is already seen, whole. The final state is the same as if one had created and the other had
   found the journal done, which is what happens when they do not cross.
3. **Why not a lock before creating.** The issue proposed that creating the journal could not run
   in two sessions at once. The turn is a lock on the journal, and on an empty database the
   journal does not exist: there is nothing to take. The only thing that can be taken without anything existing is a
   loose lock of the database (`pg_advisory_lock`), and any session can take that one: it is another
   change, which ADR 0054 closed. The database already orders the two creations (the second waits for the first
   on the catalog index); what was missing is that the second not fail.
4. **The same in the store (asked by the team in the PR review).** `createStoreTables` creates the
   `mixto_data_load` schema and the three tables with which the instances order themselves (`mixto_lock`,
   `mixto_gone`, `mixto_retired`) the first time the store is used, outside any lock: the
   locks live in one of those tables. It had the same list of errors and the same failure. It now
   uses the same rule.
5. **A single place.** `createUnlessPresent(db, sentencia, { schema } | { relation })` is in
   `@mixto/db` and is exported from its index. `@mixto/platform` already depended on `@mixto/db`, so
   the direction of the dependencies does not change, nor any `package.json`. It receives anything with
   `query(texto, valores)`: the connection of `migrate.ts` and the pool of the store. It only serves outside
   a transaction: inside, the error already undid it and asking fails (and then it returns the error).
6. **Why not add 42710 to the list.** It would work today for the same reason as point 2, but the
   list depends on which steps the creation has inside, and that changes with the server
   version and with the shape of the table. Looking at what was left does not depend on that.

## What is assumed

- **That after a creation error what the other did is already seen.** It is point 2, and the new
  test checks it in the case of 42710. If it failed, the error is returned: the instance does not
  start and applied nothing, the same as before this change. The next time it migrates. Nothing is lost
  or corrupted.
- **That what is there with that name is the journal.** The same as `if not exists`, which does not look at the
  shape either. If it is something else (a composite type with that name, for example), taking the turn fails
  afterwards and nothing is applied.

## What changes for whoever operates

Nothing to install or configure. One case changes its result: if the schema or the journal are already there and
creating fails for another reason, such as a role without permission to create schemas in the database (42501), before the
migration failed there and now it goes on. What decides afterwards is the turn and the migrations, with the
permissions the role has.

## The other creations of the repo

It was searched with `git grep -niE "if not exists" -- ':!**/drizzle/**' ':!docs/**'` and with
`git grep -nE "42P07|42P06|42710|CREATE_RACE"`. Outside tests, only these are left, in
`materialization/postgres.ts`:

- `create schema if not exists` of the schema of a connection, on preparing it (`prepare`) and on moving
  a table of the previous format (`moveLegacyTable`). Both go in a transaction with the
  lock of that connection taken, and nobody else creates that schema: they do not cross.
- `create schema if not exists "mixto_data_load"` on preparing, inside the transaction with the
  lock of the whole store. Before that transaction `createStoreTables` already ran, which left it
  created, so `if not exists` does nothing. It would only cross if someone drops it right
  in between; then that preparation fails without changing anything (the transaction is rolled back), and the
  next one creates everything again. It does not use the rule because inside a transaction it does not serve.

The others are in tests and in the world of the load walks
(`apps/web/e2e/carga/world.ts`), which builds its tables only once before launching the instances.

## How it is tested

In `packages/db/src/migrate.test.ts`:

- «una instancia que crea el diario mientras otra lo confirma entre medio termina bien y deja lo
  mismo que si migrara sola». It provokes the 42710 without depending on load. A connection of the test
  creates the journal without committing; another takes the whole of `pg_type` (`lock table … in access exclusive
  mode`). The instance, with its single connection prepared so as not to need `pg_type` ahead of
  time, starts creating the journal and stays waiting for `pg_type` right after looking at the name
  of the table. The test knows it because it sees it waiting for `pg_type` with its sequence already created, and it
  looks at it from another database. Then it commits the other creation and releases `pg_type`. The instance finishes,
  each migration is noted once, and the `drizzle` schema (relations, columns and indexes) is
  the same as that of a database migrated alone.
- «si crear el diario falla y el diario no está, la falla llega y no se aplica nada». With a type
  `drizzle.__drizzle_migrations` that is not a table, creating the journal fails with 42710 and there is no
  journal: the failure arrives and no migration is applied. It fixes a behavior that was already there.
- In `packages/platform/src/materialization/store-tables.test.ts`, «una instancia que crea las
  tablas mientras otra las confirma entre medio sigue y deja las de la otra». The same brake on
  `pg_type`, with the table of the locks. The instance first does the same once (so that its
  single connection already knows what it looks for) and its tables are dropped. The test looks that the creation
  collided with 42710 (the responses of `query`, with a spy), that the three tables were left and that the one
  of the locks is the other's.
- Those of before stay: the three ways of starting at once on an empty database (`migrate.test.ts`)
  and the four instances at once of `schema.test.ts`.

The runs, with their command and result, are in the PR and in the F2 log.

## For the tasks that follow

- The 42710 test depends on the order in which the server searches when creating a table. If a new
  version of Postgres changes that order, the test does not stay green without testing anything: it fails saying
  that the instance never reached the gap. It is necessary to search again where to brake it.
- What is created from now on outside a lock and a transaction, with
  `if not exists`, goes through `createUnlessPresent`. Inside a transaction it does not serve: there a
  lock that orders those who create is needed.

## Changes from the review

Own review (27-Nov-2026). Nothing serious: the code does not change.

- **The done condition.** With main's `migrate.ts`, the new test gives red with
  `type "__drizzle_migrations" already exists`; with main's `postgres.ts`, that of the store gives
  red on «terminó». With the fix, both 5 of 5 in a row. `@mixto/db` 312 of 312 and
  `@mixto/platform` 995 of 995.
- **The gap is the real one.** Looking at the locks from outside: the instance waits for `pg_type` with
  its sequence already created, and on releasing it answers 42710. The same in Postgres 16 and in 17. Without the brake
  on `pg_type`, the instance waits on the `pg_type` index for the other to commit and receives
  23505: it is point 2.
- **If the other is rolled back**, one's own creates the journal without error. Its sequence is left as
  `__drizzle_migrations_id_seq1`, because it chose the name when the other's was still
  taken. It already happened before this change, and nothing depends on that name.
- **Errors that are not the race.** A composite type, a view or a table of another shape with the
  name of the journal: it fails afterwards (the turn cannot be taken, the index created or
  `created_at` read) and nothing is applied, the same as before. An enum type: the failure arrives on creating
  (the guard test). A read-only database already migrated: before it failed on creating the schema
  (25006); now it starts, because taking the turn is admitted in a read-only transaction. If
  there were pending migrations, the first fails and nothing is applied. It is the case of "What
  changes for whoever operates", with another example.
- **The lock.** A session `pg_advisory_lock` would order those who create, but with a fixed
  number that any session can take, and it does not order an earlier version that creates the
  journal its own way. It is not simpler than deciding by what was left, which assumes none of that.
- **What the grep left out.** The creations without `if not exists` were also searched, outside
  migrations and tests: the unique index of the journal goes inside the turn; the staging table of the
  store carries a new name per load; the reference data creates its schema in a
  transaction and fails on purpose if it already exists. None runs at the same time as another equal one.

## Note of 27-Nov-2026: the brake of the tests (ADR 0188)

What "How it is tested" says about the brake is no longer so. Taking the whole of `pg_type` forced
warming up the instance's connection. If its catalog cache was emptied, because other sessions
of the same Postgres did a lot of DDL, the instance stayed waiting before the gap: that of the
journal expired and that of the store received 42P07. Now both tests use `raceInTheGap`
(`@mixto/db/testing`). The brake lets `pg_type` be read and does not let it be written, no warming up is needed,
and the test fails if the instance did not collide with 42710. Point 2 and what is assumed stay
the same. See ADR 0188.
