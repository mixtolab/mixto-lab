# 0054. The turn of migrations

Phase and task: F1

Date: 2026-11-19. Status: accepted, reviewed. Fix (N4). Anything marked as a proposal was not requested.

## What was happening

`packages/db/src/migrate.ts` ordered the instances that migrate with a bare database lock and a fixed
number (`pg_advisory_lock(7216530914)`). That lock can be taken by any session of the database, also a
person's query through the materialization store (ADR 0033). While it holds it, an instance that starts
waits. Through a connection intermediary in transaction mode, it can be held as long as the
intermediary's connection lasts.

## Decision

1. **The turn is a lock on the migrations journal:**
   `lock table drizzle.__drizzle_migrations in exclusive mode`. That table already exists, and in the
   `drizzle` schema no other role has permissions: drizzle creates it without giving anything to anyone. Besides,
   the store's check (ADR 0033, `isolation.ts`) does not open sessions if its read role
   has any permission, read or write, on a table outside its schema, and that
   includes the journal. It adds no tables or schemas. It adds an index to the journal (point 7), which goes in
   backups like any other.
   - A role without usage of the schema cannot name the table: `lock table`, `select … for update`,
     `insert`, `comment` and creating something in the schema fail by permission (42501).
   - By its internal number it does reach functions like `pg_relation_size(oid)`, which take a light
     lock (`access share`) while they run and release it: once the statement finishes it holds nothing
     on the journal (there is a test). And even if it had it, `exclusive` does not clash with that lock
     or with any read of the journal.
   - `access exclusive` is not used, which does clash with any read.
2. **Everything goes in a single transaction on a single connection:** taking the turn, reading the last
   recorded migration, applying the pending ones and recording them. If the connection is cut or the
   process dies halfway, the database undoes everything and releases the turn. Nothing is left half done
   or held.
   - That is why drizzle's `migrate` is no longer called: it opens its own transaction and reads the
     last recorded one before opening it.
   - drizzle's `readMigrationFiles` is used with its same rule: it applies the migration whose date in
     the folder's journal is later than the last recorded one. The schema, the table, the columns and
     the fingerprint are the same. A previously migrated database stays the same, and there is a test.
   - Statements go through drizzle, as before, so a failure arrives in the same shape.
3. **On an empty database, the journal is created before taking it.** It is created outside the
   transaction, with `if not exists`. If two instances create it at once, one receives a duplicate key
   error (23505). That error only comes out when the other creation has already committed, so when
   retried the journal already exists. Only those two statements are repeated, up to three times. Three
   is a cap, not what makes it work: each failure means another already created, so one retry is enough,
   however many instances there are (measured in the review).
   - _Note of 2026-11-26 (ADR 0180):_ the list of errors was not enough: two creations that cross can
     also answer 42710. It no longer retries based on the error code: if creating fails, it asks whether
     the schema or the journal are already there, and if they are it goes on.
4. **The wait for the turn has no deadline.** `lock_timeout` and `statement_timeout` are left at 0 only
   for that statement; migrations run with whatever deadlines the database has. Whoever has the turn
   can only be another instance of the app, and if it dies, the turn passes.
5. **The database soon notices that the migrating process died (proposal).** These settings apply only
   to the transaction (`set local`), because the connection belongs to the app's pool:
   - `client_connection_check_interval`, 5 s: the database checks the connection even if a statement is
     still running. Without that, a process that died in the middle of a long statement holds the turn
     until the statement finishes. And if that statement was waiting for a table lock, the app's queries
     queue up behind it.
   - Network keepalives (`tcp_keepalives_*`: 30 s, 10 s and 3 attempts), for a machine
     that disappears without closing the connection.
   - Where the database does not accept a setting (checking the connection does not exist on all server
     platforms), it goes on without it: it does not fail the migration.
6. **It still requires a direct connection to Postgres**, for another reason than before: the database
   knows the process died only if the connection is its own with that process. With an intermediary in
   between, the database sees the intermediary, which is still alive, and whether the transaction is
   undone depends on it.
7. **The journal does not accept the same migration twice (from the review).** With the turn taken,
   `runMigrations` checks whether the journal has a unique index on the date (`created_at`) and, if
   missing, creates it (`__drizzle_migrations_created_at_once`). It is what covers whoever migrates
   without taking this turn: see "Changes from the review".
   - Each migration's date is different: `scripts/check-migrations.mjs` requires that those of the
     folder's journal go strictly in order, and drizzle's rule would already skip a
     repeated one.
   - The check looks at the shape of the index, not its name. If there is none and the name is taken by
     something else, creating fails and nothing is applied.
   - On a journal that already has a migration recorded twice, creating the index fails (23505) and the
     migration does not advance: migration does not go on over a database that already had one applied
     twice. Whoever operates fixes it, checking what was applied more than once. Comparing fingerprints
     is another change.
   - drizzle's `migrate` still works on a journal with this index: it does not look at it.

## What is assumed

- **Nobody with the app's credential, or a superuser, takes the journal from outside.** If they do,
  migrations wait until they release it. It is whoever operates the database.
- **The old order and the new do not exclude each other**, and it is no longer necessary to assume they
  do not overlap. An instance with the fixed number and another with the new turn may find the same
  migration pending at once. The review measured it and closed it with point 7's index: one of the two
  fails and the database undoes what it did. The fixed number is not taken again: that would open
  another change again. Detail in "Changes from the review".
- **Whoever has the turn is alive and making progress, or is dead.** If it stays alive but stopped,
  those waiting keep waiting: see "What remains" in "Changes from the review".

## What it costs

- drizzle's rule for working out what is pending is repeated here, in a few lines. If a new version of
  drizzle changes its journal, it has to be checked when upgrading it. The test "deja el mismo diario
  que drizzle" warns of it.
- A migration that cannot run inside a transaction (`create index concurrently`) still
  cannot be written. It was already so with drizzle, which also applied everything in one transaction.
- Two things have no test in the repo. The network keepalives, because it needs cutting the network
  without closing the connection (killing the process is tested). And going on without a setting the
  database does not accept, because the tests' Postgres admits them all.

## How it is tested

- `packages/platform/src/materialization/migration-order.test.ts`, the done criterion. It opens a store
  session with a space's read role, which takes the old fixed number. Then it logs in as that role with
  its password, in a write transaction, and tries ten ways of taking the journal: all fail by
  permission. By its number it reaches the journal's size, and when it finishes it holds no lock on it.
  With all that taken, `runMigrations` applies a pending migration within 15 s. With main's
  `migrate.ts`, the same test fails: the migration is still waiting at 15 s.
- `packages/db/src/migrate.test.ts`:
  - With short deadlines set on the database (`lock_timeout` 100 ms, `statement_timeout` 2 s), the
    second instance waits its turn some five seconds and finishes, and the migration runs with the
    database's deadlines. Without each of the four settings, the test fails.
  - Two instances, each with its pool, on an empty database, in three ways: with nothing in
    between; with a third connection that leaves the journal's schema half created; and with the journal
    half created. Both finish, and each migration is noted once. Without the retry,
    all three fail.
  - The connection holding the turn is cut (`pg_terminate_backend`) halfway through a migration. Nothing
    of what it did remains, and the other instance, which was waiting, migrates.
  - The migrating process is killed (`SIGKILL`) halfway through a ten-minute statement, and the other
    instance migrates in seconds. Without checking the connection, the test expires at 60 s.
  - A database migrated with drizzle's `migrate` and another with the one here leave the same journal, and
    each follows what the other left.
  - From the review: the previous version (fixed number and drizzle's `migrate`) and the one here
    migrate at once a database behind both, with a migration that only changes
    data, in both orders. Both apply it and stay stopped at a gate the test
    releases, so it does not depend on timing. The one here finishes, the old one fails with 23505 and the
    migration is left applied and noted once. Without the index, both finish and it is left twice.
  - From the review: the journal rejects a repeated row, running it again does not add another index, and
    on a journal that already brings a migration twice nothing is applied.
- The earlier ones still pass: `schema.test.ts` (four at once on the same pool) and
  `migration-0005.test.ts` (the shape of a failing migration's error).

## For the tasks that follow

- **Comparing the fingerprints of applied migrations:** it goes inside the same transaction, after
  taking the turn, in `applyPending` of `packages/db/src/migrate.ts`. There all the journal rows are
  read and compared with `readMigrationFiles` before applying anything. With the turn taken, nobody
  records anything in between.
- Every change to how migrations are applied (`packages/db/src/migrate*`, a sensitive route) reads
  this ADR and 0048. If one day the turn changes form with installations already running, the journal
  index still prevents a migration from being applied twice: while versions coexist,
  one of the two fails. Also taking both turns, the old and the new, makes the
  second wait instead of fail, and it can only be done if the old one is out of a query's reach.
- `apps/web/src/server/setup.ts` uses another loose fixed-number lock for the first start.
  It goes in a separate issue (see ADR 0033).

## Changes from the review (2026-11-19)

Fable 5.2 reviewed, high effort. One serious finding, fixed with its test; the rest was
reproduced.

### The serious one: a migration could be left applied twice

The PR left as an assumption that the previous version and this one do not migrate at once. What was
looked for and what was measured, against real Postgres:

- **Who migrates and when.** The app does not migrate by itself on starting in any mode: `runMigrations`
  is called only by `packages/db/src/cli/migrate.ts`. In server mode it is run by the compose's
  `migrate` service, one per installation, with the app stopped (ADR 0016): there two versions do not
  cross. In serverless and in the manual installation whoever publishes runs it, "from the publishing
  process or from your machine" (`docs/deployment/serverless.md`), and `docs/installation.md` promises
  it is safe to run it at once. Nothing in the product prevents two publications, one of each version,
  from migrating the same database together. Today there is no installation (the internal log; the test
  on a real platform is still pending, ADR 0017), but nothing prevents creating one from a commit before
  this one. Given the rule that a failed assumption must never corrupt data, it is not enough that today
  there are no installations.
- **The case.** A database migrated by the old version and a pending migration that only inserts a row.
  With the PR as it was, in both orders (the new first and the old first) both succeed, the row is left
  twice and the migration is left twice in the journal. The old one reads the journal before opening its
  transaction and without a lock on it; `exclusive` lets it read.
- **`access exclusive` is not enough.** It only covers "the new first": the old one's read of the
  journal waits for the new one to finish. With "the old first" the old one already read, has nothing
  taken on the journal until it notes, and the new one takes the turn all the same: it is left twice.
  Besides it clashes with any read of the journal, such as the backup's. `exclusive` was kept.
- **What closes it.** Point 7's unique index. In both versions, a migration's statements and its journal
  row go in the same transaction. The one that arrives second to note waits for the journal lock, and
  when the other commits, the database rejects it (23505) and undoes everything it did. It does not
  depend on who starts first or how long each takes.
- **Other orders, measured with the index.** If both touch the same rows, one waits for the
  other and the database cuts one (23505 or deadlock, 40P01): it is left once. If the old one already noted
  without committing, the new one waits for the turn and finds nothing pending. On an empty database,
  ten runs of both at once: one always finishes and the other fails (42P07, 40P01 or 23505),
  and the journal is left with each migration once.
- **What it costs.** When they cross, the loser fails instead of waiting; running it again
  finds nothing pending. And the journal is no longer identical to the one drizzle creates: it has one
  more index.

### What was reproduced

- The PR's claims, with the change on and off: with main's `migrate.ts` the role test is left
  waiting at 15 s; with a single attempt the three of the empty database fail (three
  runs); without each of the four settings of the wait the deadlines test fails; without
  checking the connection the dead process test expires at 60 s.
- **The retry of creating the journal does not depend on the count.** Twelve instances stopped at
  creating the schema, twelve at the journal's and twelve with nothing in between, with the cap lowered
  to two attempts: 21 rounds, none fails.
- **The read role does not take the turn.** Logging in with its password, besides the ten ways of the
  test: `vacuum`, `analyze`, `vacuum full` and `cluster` of the whole database, `reindex`, and by number
  the size, sequence and index functions (`brin_summarize_new_values`, which takes a lock on the table
  before checking anything and releases it on failing), among others: fifty more ways. None leaves it a
  lock on the journal or on its indexes. With the role repeating those functions nonstop, a pending
  migration was applied in 9 ms.
- ADR 0033's intermediary section says what the code does. The turn lives inside
  a transaction and its settings are `set local`: through an intermediary in transaction
  mode nothing is left taken on a connection that passes to another.
- `test-database.ts` keeps what came from another change (the owner's session lock and the cleanup of
  orphans) and what came from this PR.

### What remains

- **Alive but stopped.** If the process that has the turn is stopped without dying (measured with
  `SIGSTOP`), the connection stays open, the database notices nothing and those waiting keep waiting:
  at 40 s they still were. Whoever operates takes them out, by cutting that connection (`pg_terminate_backend`), and
  then they migrate. It was already so with the fixed number. The read role cannot cause it.
  Proposal, not done: an idle transaction deadline (`idle_in_transaction_session_timeout`)
  only for the migrating transaction, which cuts whoever stopped between two statements.
- **A sequence does get taken by number.** `nextval` on the number of any sequence takes a lock
  (`row exclusive`) before checking permission. Logging in with the role's password and catching the
  error with a savepoint, it lasts as long as its transaction (measured). It does not block the turn or
  noting in the journal; it would make a migration that changes or deletes that sequence wait. Through
  the store's session it keeps nothing (measured in Postgres 16.16): the query fails, its transaction
  ends and the lock is released. It was not measured in Postgres 17, where the view `pg_sequences`
  changed; there, at most, it would last as long as the query's deadline. It belongs to ADR 0033, not to
  this one.
- A transaction deadline set on the database (`transaction_timeout`, from Postgres 17) also cuts
  the wait for the turn: the migration fails without applying anything.
