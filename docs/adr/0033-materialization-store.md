# 0033. Materialization store with an isolated role

Date: 2026-11-18. Status: the builder's proposal, reviewed (see "Changes from the review").
Task 16 of F1. What is marked as a proposal was not asked for.

> **Note (ADR 0064).** The store is no longer per space but per connection: a schema
> `mixto_data_c_<conexión>` and a role for each connection, and the contract receives the connection
> (`StoreOwner`). `dropWorkspace` was replaced by `dropConnection`, and the table of names
> below is that of the previous format, which the store converts on its own. The rest (the isolated
> credential, its key, the checked isolation) remains the same.

What was asked: the place where data that does not live in a SQL source (a file, a
spreadsheet, an API) is copied, to query it with SQL. It is used by task 17 (a file of a million
rows that is queried with SQL) and later by 22 and 23. It runs with an isolated database role. It is
finished when a test proves that the role cannot read the configuration tables.
It has to work in server mode and in serverless, without a fixed provider.

## Decision

### A contract, an implementation in the app's database

`MaterializationStore` (`packages/platform/src/materialization/types.ts`) is one more adapter,
like the cache and the files (ADR 0012): its contract, an implementation and a conformance
suite (`describeMaterializationStoreConformance`, in `@mixto/platform/testing`). Today's
implementation lives in the app's own Postgres database: it adds no service, works the same
in both modes and ties to no provider. An embedded analytical engine remains as a possible
second implementation, without touching whoever uses the store.

The contract has two paths with different credentials:

- **Writing** (`replaceTable`, `dropTable`, `dropWorkspace`): the app, with its own credential.
  It checks the names itself and the values travel apart from the statement's text.
- **Reading** (`openSession`): an isolated credential per space. The SQL a person writes
  runs through there, so the credential is the guarantee.

### The read role: one per space, with its own entry

First the simplest was tried, `SET ROLE` to a role without permissions over the app's connection, and
it does not work: a query can undo it inside the same statement.
`select set_config('role', 'none', true), query_to_xml('select * from <tabla de configuración>', …)`
returned the table. A connection that entered with another user has nothing to go back to: that same
attempt, `set role`, `set session authorization` and `pg_read_file` all failed for permission.

That is why each space has a database role that enters with its own password (`LOGIN`), and a
schema of its own:

| What                          | Name                                                      |
| ----------------------------- | --------------------------------------------------------- |
| The space's tables            | `mixto_data_<identificador del espacio sin guiones>`      |
| Where loads are built         | `mixto_data_load` (the role does not see it)              |
| What the app takes turns with | `mixto_data_load.mixto_lock` (the role does not reach it) |
| The read role                 | `mixto_reader_<24 hex de sha256(base, espacio)>`          |

The role's name carries the database because roles belong to the whole server: a copy restored
alongside, or the test databases, do not step on each other. The role is `NOSUPERUSER NOCREATEDB NOCREATEROLE
NOINHERIT NOREPLICATION NOBYPASSRLS`, with `default_transaction_read_only = on`. It only has
`USAGE` on its schema and `SELECT` on its tables.

One per space (proposal: the plan asked for "an isolated role"). With a single one for all, a
query of one space would read the tables of another. F6 adds several spaces per installation "without
anything crossing", and this already meets it.

### The role's password

It is not saved anywhere. It is derived from `AUTH_SECRET`:
`HMAC-SHA256(sha256("mixto/materialization-role/v1:" + AUTH_SECRET), "password\0" + rol)`. It goes to
the database already turned into its SCRAM-SHA-256 verifier (`scram.ts`), so the password does not appear in
the text of `CREATE ROLE` or in the server's log. There are no new variables.

If on connecting the database rejects the password (`28P01` or `28000`), the store prepares the space
again and tries once more. That covers a database restored on another server, a role deleted by
hand or a changed `AUTH_SECRET`.

### Preparing and checking, and if something does not match, not opening

The app prepares a space's place the first time it uses it and again every hour (`prepare`
in `postgres.ts`). It creates or updates the role and its password, creates the schemas and gives the permissions. It
does it in one transaction, and so that two instances do not clash each one first takes a row of
the table `mixto_data_load.mixto_lock` (`select … for update`): one per space and another for the whole
store. It can be repeated without changing anything.

The database's advisory locks (`pg_advisory_lock`) are not used for this. Those can be taken by
anyone who connects, also a person's query, and besides they are seen in `pg_locks`
while the app holds them. A row of a table the read role does not reach cannot be
taken from a query. The other precautions:

- each wait of the app for a row or a table has a deadline (`lock_timeout`, 30 seconds);
- the session releases everything the query may have left on the connection, also the advisory
  locks it may have taken (`discard all`), before returning it to the pool.

Then it checks in the database that the role is isolated (`isolation.ts`), asking for its
effective permissions with `has_*_privilege`. That way it also counts what is given to all (`PUBLIC`), what is
given by column and what is inherited. It is a problem:

- an extra attribute;
- being a member of another role (for example `pg_read_all_data`);
- owning something;
- being able to read any table, view or sequence outside its schema, or to write in its own;
- being able to create in a schema or in the database;
- using the schema of another space or that of the loads;
- being able to run a `SECURITY DEFINER` function outside the catalog;
- having `lo_compat_privileges` on.

If there is any problem, the store opens no sessions. The reason goes to the operator's log, and
the response says `config_invalid` with `reason: "store_not_isolated"`. Without permission to create
roles, it says `reason: "store_unavailable"` with `problem: "cannot_create_roles"`. The rest of the
app keeps working.

The app's credential needs `CREATEROLE` or to be a superuser. In server mode the database's
user is already a superuser, and managed Postgres usually give `CREATEROLE` to the main
user. It was written down in `docs/installation.md` and in `docs/deployment/serverless.md`.

**Open, for the team.** The check was only run against the usual Postgres 16 (the
official image, the same as CI's). A managed Postgres that brings its own objects readable
by all, helper `SECURITY DEFINER` functions or `CREATE` on `public` would leave the store
always "not isolated", and the app cannot fix it on its own. No provider can be checked from
here. If it happens, the log says so: `materialization.store_not_isolated` brings the list of
problems, each with its class (`kind`) and the object (`object`). The operator can remove that
permission, or it is decided which of that provider's objects are accepted. Today the
objects that come with an installed extension are already left aside.

### Loading: building apart and swapping at once

`replaceTable` does the following:

1. Creates a table in `mixto_data_load` and fills it in batches of 5000 rows or 8 MB: an array
   of texts per column, with `unnest` and each type's conversion in the database.
2. Analyzes it.
3. In a short transaction moves it to the space's schema, deletes the previous one, gives it the
   name and gives `SELECT` to the role.

Whoever queries sees the previous table or the new one, never one halfway. If the load fails, is
canceled or goes over `maxRows`, the previous one stays and the half-built table is deleted. One left over
from a fallen process is deleted after 24 hours. The swap waits at most 30 seconds for the queries
that read the previous table to finish.

Each value is checked with `isCommonValue` before sending it. If a value does not have its form,
the fault is of whoever delivers the rows: it comes out as `internal`, without the value. If it has the form
but does not fit (an integer of more than 64 bits, a text with the null character), the fault is one of
`configuration`: it is fixed by choosing another type.

| Common type | In the store                                      |
| ----------- | ------------------------------------------------- |
| `text`      | `text`                                            |
| `integer`   | `bigint`                                          |
| `decimal`   | `numeric`                                         |
| `float`     | `double precision`                                |
| `boolean`   | `boolean`                                         |
| `date`      | `date`                                            |
| `datetime`  | `timestamp with time zone` or `without time zone` |
| `time`      | `time without time zone`                          |
| `json`      | `jsonb`                                           |
| `binary`    | `bytea`                                           |

A date and time column takes the form of its first non-empty value (ADR 0022): instant if
it ends in `Z`, without zone if not. Mixing the two is a `configuration` error. If the column
comes empty in the first thousands of rows and instants arrive later, it is changed without losing
anything, because up to there it was all empty. Dates and times are kept down to the microsecond; anything
finer is rounded.

Names: they are saved as they are and always quoted. Not accepted:

- empty or of more than 63 bytes (the database would cut them without warning);
- with control characters;
- repeated in a table;
- tables that start with `pg_` (the catalog is searched first);
- columns with the name of a system column (`xmin`, `ctid`, …).

Up to 1000 columns.

### Reading: a session with the shape of a SQL connector

`openSession(espacio)` delivers something with `introspect`, `execute` and `close`, like the session of a
connector of the SQL family. `executeQuery` of `@mixto/query` uses it the same (there is a test). Each
query runs in `begin read only`, which sets with `set local`:

- the deadline of each statement and that of the open transaction doing nothing;
- `search_path` to the space's schema, so one writes `select … from ventas`;
- `TimeZone` UTC, `DateStyle` ISO and `bytea_output` hex;
- `extra_float_digits` and `cursor_tuple_fraction`.

Nothing is set on connecting. That is why it works through a connection intermediary in transaction
mode (serverless).

The query goes inside a database cursor: `declare "mixto_read" no scroll cursor for
<consulta>`, always sent as a prepared statement. With that:

- it can only be a read (`select`, `with`, `values`, `table`). Anything else does not even
  run: `set`, `do`, `commit`, `prepare`, `listen`, `lock`, `explain`, `copy`. The engine already
  asked for that with its filter; here the database requires it;
- it cannot bring two statements, neither with values nor without them;
- the transaction is always ended by the session, never by the query.

The result is asked for in batches (`fetch`) and converted with the same type table as the
Postgres connector (ADR 0026). Before each batch the session sets the deadline again, with the
time left. It is needed: the database counts the deadline again on each batch, with the value it
has at that moment, and a query can change it (`set_config('statement_timeout', '0',
true)`). That way no batch runs without a deadline. The catalog lists only the space's tables, with
path `[tabla]`.

It declares `catalog`, `streaming` and `read_only_session`, without `cancel` or `estimate`. Canceling
releases the connection, and what was running on the server ends at its deadline. Closing the session with
a call still in progress discards the connection instead of returning it to the pool.
(It changed with [ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md): on releasing the connection, the pool also asks the database to cut what
was running; if the request does not arrive, it ends at its deadline. The idle deadline is set again after
each batch.)

There is one pool per role, with `DATABASE_POOL_MAX` connections at most, which are closed after ten
seconds without use. The address is that of `DATABASE_URL` with the role's user and password.
(It changed with [ADR 0045](0045-shared-connection-cap-for-the-store-and-tests.md): today it is a single
pool for all roles, with `DATABASE_POOL_MAX` connections at most among all; a
connection still serves only its role.)

### The account: table `materialization` (migration 0019)

One row per table of the store:

- `table_name`, which is not repeated in the space;
- the connection it comes from;
- `status`: `loading`, `ready` or `failed`;
- `columns`: the `materialization-columns` document, with its schema version, its frozen
  schema and its example;
- `row_count`, `source_fingerprint` and `refreshed_at`;
- the load in progress, with `load_id` and `load_started_at`;
- the last error, as `toSourceErrorData`.

The database's rules:

- `columns`, `row_count` and `refreshed_at` go together;
- there is an error if and only if the state is `failed`;
- a load in progress has a number and a time.

The connection cannot be deleted while it has materializations: there is no cascading delete.

`materialize` and `removeMaterialization` (`service.ts`) keep the row and the
store in agreement. A load takes the name, loads and leaves the row `ready`, or `failed` with the error and the
previous data in view. Another connection cannot take someone else's name (`table_taken`), and
two loads are not started at a time (`loading`). A load that has taken more than an hour is given up as
abandoned (the process doing it went down), and another can take its place. A load cuts
itself off at 50 minutes, even if the source does not answer: that way a load that kept running never
puts its table on top of a newer one's, with a margin for clocks that do not quite match
between instances. Removing deletes first the store's table and then the row. (It changed with
[ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md): the table and the row are removed together, in one transaction of the store.) Both
remain in the audit (`materialization.refreshed`, `materialization.deleted`), with names and
counts, never values.

### Copies and restoring

The `mixto_data_*` schemas go into the database's backup like any table. The roles
do not, and `backup.sh` and `restore.sh` do not copy permissions (`--no-owner --no-privileges`). On starting
again, the app prepares each space again: it creates the role if missing, gives it the permissions and
checks again. There is a test that removes the permissions and starts another instance.

## Proposals (they were not asked for)

- A role and a schema per space, instead of one role for the whole store.
- The password derived from `AUTH_SECRET` and sent as a SCRAM verifier.
- The isolation check in the database, every time a space is prepared, with the closing
  if it fails.
- Preparing again every hour and when the password fails.
- The service with the `materialization` table, the `materialization-columns` document and the
  audit actions, which task 17 uses as is.
- Cutting a load at 50 minutes so it does not step on a newer one.
- The precautions with locks: a table of our own the role does not reach, a deadline and cleaning the
  connection on closing the session.
- `dropWorkspace`, for when a space is deleted (F6).

## What it costs

- The app's credential needs `CREATEROLE`. Without it there is no store.
- In serverless, the connection intermediary has to accept users it does not have
  written. If it does not accept them, the store is not available. The way out would be a separate
  address for the store (`MATERIALIZATION_DATABASE_URL`), which was not added.
- Changing `AUTH_SECRET` changes each role's password. While instances with the old
  secret and the new one coexist, each one sets its own again when the other's fails. It resolves itself when
  all have the new one.
- Each space with open queries uses its own connection pool. Many spaces active
  at once add connections to the database. (No longer: ADR 0045. Now spaces share a cap, and
  what it costs is that with the cap full they wait their turn.)
- Canceling does not cut on the server: the query goes on until its deadline. (No longer: [ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md).)
- Dates and times finer than the microsecond are rounded.
- A role changed by hand, or a permission given to all after preparing, is noticed at most an
  hour later, on checking again.
- **The data is isolated; the names and sizes are not.** The read role can read the
  system catalog, like any Postgres user. There it sees, of all the tables of the
  database (those of configuration and those of other spaces, with each space's identifier in
  the name of its schema):
  - the names of the tables and columns, and their rules;
  - how many rows each one has, more or less (`pg_class.reltuples`, `pg_stat_all_tables`);
  - how much it takes (`pg_relation_size`).

  It does not see a single row. The column statistics (`pg_stats`) only show what the role
  can read. Hiding that too would ask for a database per space.
- A query can keep one of its tables being read while it runs, and with that make the
  swap of that table wait up to the 30-second deadline (no data is lost, that load fails).
- **The database's advisory locks cannot be taken away from anyone.** A query can take
  one (`pg_advisory_lock`) and hold it while it runs. The store no longer uses them, but the
  migrations do (`packages/db/src/migrate.ts`, with a fixed number): a query can make
  a starting instance wait, at most as long as the query lasts. Through a
  connection intermediary in transaction mode it can be longer: the lock stays on a connection of the
  intermediary that the session does not manage to clean, and that connection keeps it. It remains open (see
  "Changes from the review"). (It changed with [ADR 0054](0054-migrations-take-turns.md): the
  migrations no longer use an advisory lock; they take turns with a lock on their journal, which the read
  role does not reach. What is accepted about the intermediary is at the end, in "The connection
  intermediary and what a query leaves behind".)
- A read query can still make the database work: fill disk with temporary
  files on sorting, or write in the change log (`pg_logical_emit_message`).
  Always within its deadline. The caps go with task 24.

## For the tasks that follow

- **17 (file of a million rows):** read the file with its connector and call
  `materialize(db, getMaterializationStore(), { workspaceId, connectionId, table, columns,
  rows, sourceFingerprint, maxRows, actorId })`. `rows` is an iterable of batches, one at a time, which
  does not load the whole file. In `query-run.ts`, `connectorOf` today rejects what is not of the
  `sql` family. For a materialized connection, open `store.openSession(workspaceId)` and pass
  `store.dialect` and `store.capabilities` to the engine. The rest of the nine steps stays the same.
  Besides, 17 has to:
  - decide the table name the person sees and how they write it. A name with capitals
    or spaces goes between double quotes.
  - before deleting a connection, remove its materializations with `removeMaterialization`. Today
    the foreign key prevents it, and the delete answers a database error.
  - put up the screens: the state, the last load and the error.
  - know that the session only accepts a read (`select`, `with`, `values`, `table`): it is what
    the engine's filter already asks for.
  - Measured here: a million rows of five columns loads in about 2.4 seconds and takes 73 MB
    in the local Postgres; grouping over them takes 0.13 seconds.
- **22 and 23:** the same, with their connector. One table per resource of the source, with the name
  each one decides.
- **11 (queue and concurrency):** the per-connection limits apply the same. Cutting on the server on
  canceling (with `pg_cancel_backend` from the same role) is left for when the queue needs it.
  Meanwhile, what keeps running ends at its deadline, which the query can no longer take off itself.
  (Done in [ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md), with the protocol's cancel request and not with `pg_cancel_backend`.)
- **19 (retention):** the error of `materialization` saves the source's message, which may
  repeat a value. It goes with the same rule as `query_run`.
- **24 (installation limits):** a cap of connections per role (`ALTER ROLE … CONNECTION
  LIMIT`) and of tables or bytes per space, if needed.
- **S15 (encryption at rest and expiry of materializations):** `refreshed_at` and `created_at`
  are in the row. Expiring is `removeMaterialization`. The encryption at rest is the database's.
- **F6 (several spaces):** one space's data is no longer read by another; the names of its
  tables are seen from the catalog (see "What it costs"). If that is not enough, the way out is one
  database per space. On deleting a space, call `dropWorkspace`. Today the row of
  `materialization` is deleted in cascade with the space, but the schema and the role stay.

## How it is tested

In `packages/platform/src/materialization/`, against real Postgres (each file's test
database):

- **The condition of done** (`postgres.test.ts`, "el rol de lectura de un espacio"):
  1. It walks the database's catalog and takes every table, view or sequence outside the space's
     schema and the system catalog. There are more than 20: `connection_secret`, `user`,
     `audit_log`, `drizzle.__drizzle_migrations` and another space's table, among others.
  2. For each one, it checks that the role has no permission and that a real `SELECT` through the
     store's session fails for permission.
  3. Control: the same session does read its table.
- **Escape attempts**, each one fails:
  - `set_config('role', 'none')` with `query_to_xml`;
  - `set_config('role', 'postgres')` and `set session authorization`;
  - `pg_authid`, `pg_read_file` and `lo_import`;
  - `table public.connection_secret`;
  - another space's table with its schema;
  - inserting, creating a temporary table and turning off read-only;
  - two statements in one.

  The review left the list at 40 attempts (see "Changes from the review"). The role's password is not
  seen in the catalog.
- **The entry**: with a wrong password, the database rejects the role (`28P01`). It is the negative
  control that the tests test the password and not a database that lets in without it. And a
  lock a query takes is no longer there after closing the session.
- **The password**: with three provoked failures (a query without permission, a role that stops being
  isolated and a preparation that does not finish), the password and its verifier do not appear in the
  log or in the errors, or in `materialization`, `audit_log` or `app_setting`. Control: with
  that same password one does get into the database from outside the app.
- **What a query cannot leave behind** (from the review): taking off its deadline, leaving something
  running without a deadline on canceling, an open transaction that nobody finishes reading, a
  connection returned to the pool with a call in progress, something saved on the connection for the session
  that follows, and the app's locks.
- **The check**: nine extra permissions, set by hand:
  - being a member of `pg_read_all_data`;
  - a configuration table, or a column, given to the role;
  - a table given to all;
  - another space's schema;
  - creating in `public`;
  - writing in its tables;
  - a `SECURITY DEFINER` function;
  - `CREATEDB`.

  Each one is found, and another instance of the store opens no sessions.
- **Preparing**:
  - with a credential that only has `CREATEROLE` (not superuser), it works end to end;
  - without it, it warns `cannot_create_roles`;
  - after removing the permissions like a restore, another instance puts them back;
  - with the password changed from outside, it gets in all the same;
  - two instances at once do not clash;
  - `dropWorkspace` leaves no schema or role.
- **The conformance suite** (12 cases):
  - the ten types round trip;
  - the catalog;
  - replacing;
  - a load that fails halfway leaves the previous one;
  - values that do not fit;
  - the form of dates and times;
  - the row cap;
  - canceling;
  - another space is not seen;
  - the session does not write;
  - deleting;
  - names that do not work.
- **With the engine**: `executeQuery` over the session, with parameters and limits, plus the deadline and
  cancellation.
- **`service.test.ts`**:
  - the row, the versioned document and the audit;
  - `table_taken`, and `loading` while another load runs;
  - a load that goes over its deadline is cut even if the source does not answer, and leaves the previous
    data;
  - an abandoned load (the row taken two hours ago) is taken over, and what remains in the store
    is that of the new load;
  - a failed load saves the error and leaves the data;
  - checking the request;
  - removing;
  - another space;
  - that the connection is not deleted with materializations.
- `scram.test.ts`: the verifier's form.
- The tests create server-wide roles and delete them on finishing, after deleting their
  database.

## Changes from the review (2026-11-18)

Another session reviewed the store from scratch, trying to get out of the isolation. It ran more than 200
statements built on purpose through the store's session: changing role or session, system
functions, server files, `COPY`, large objects, extensions, XML, catalog
views, sequences, the `public` schema, `search_path`, comments, names with quotes,
several statements, and what stays on the connection when it goes back to the pool. It also ran the
conformance suite and the isolation tests through a connection intermediary in transaction
mode, with the read roles going through it. The tests and the repository's checks
passed before starting.

**No query read a row of a configuration table or of another space.** The role with
its own entry holds. What was found is of another kind: ways of leaving the app without
service from a query. Each one was first left as a test that failed, and then was
fixed.

- **A query could take off its deadline and stay running forever on the app's database
  (serious).** The database counts the deadline again on each batch of rows, with the value it has at
  that moment, and a query can change it:
  `select set_config('statement_timeout', '0', true), …`. Once past the first batch, the rest
  ran without a deadline. In the test, a query with a deadline of 1.5 seconds slept 30. If whoever
  asked for it canceled, the app released the connection and the process went on in the server, with its tables
  taken. Each query like that left a connection of the database occupied, which is the same as the app's
  and has a fixed number of them.
  Now the query goes inside a database cursor (`declare … cursor for`), and the session
  sets the deadline again before each batch (`fetch`), with the time left. It also sets
  how long the open transaction can stay doing nothing. The session no longer depends on
  `pg-cursor`.
- **What is not a read no longer runs.** Before, `prepare`, `listen`,
  `commit`, `do`, `lock table` and `set` went through the session. They read nothing of others, but a prepared statement stayed
  on the connection for the next session of the same space, and `commit` ended the transaction
  the session believed it had open. Inside the cursor, the database rejects them all. As a side effect,
  the guard against `COPY` is no longer needed.
- **A query could jam the whole store by taking its locks (serious).** The numbers of
  the locks came from the secret so that nobody would guess them, but they are seen in `pg_locks`
  while the app holds them. In the test, a space's session read them from there, took them, and
  another instance could not prepare another space: `store_unavailable`. The whole store's lock
  reached all spaces. Now the app takes turns by taking rows of
  `mixto_data_load.mixto_lock`, which the read role does not reach.
- **Closing the session with a call in progress returned the connection to the pool with its transaction
  open**, and the next session of the same space took it. Now that connection is discarded.
- **On closing, the session cleans the whole connection** (`discard all`) and not only the locks. If
  an open transaction remained, that fails and the connection is discarded.
- The escapes test went from 13 to 40 attempts, and there is a new test that the role's password
  does not come out in the log, in the errors or in the tables.

Two things the review added without their coming from a finding (proposal):

- **The open transaction doing nothing also has a deadline**
  (`idle_in_transaction_session_timeout`, the same as the query's). If whoever reads a result
  is left halfway and does not close (a serverless function that freezes, for example), the database
  closes that transaction on its own and releases the table, which otherwise would make a load's swap wait.
  It has its test.
- **The cursor is planned like any query** (`cursor_tuple_fraction = 1`). By
  default the database plans a cursor to deliver the first rows quickly, and here all
  that are asked for are read. No test: it is a performance setting.

Measured again with the new session, on the local Postgres: a million rows of five columns
loads in 2.3 seconds, grouping over them takes 0.1 seconds and reading 100,000 rows, 0.13.

Reviewed, without change:

- **The role's password.** It is not saved, and does not appear in the log, in the errors or in the
  audit (there is a test). The key it comes from uses its own prefix
  (`mixto/materialization-role/v1:`), different from that of the other two keys that come from
  `AUTH_SECRET`, so knowing a password says nothing about the others or about the secret.
- **The two modes.** Nothing is set on connecting. Through an intermediary in transaction mode passed
  the conformance suite, the isolation between two spaces with 40 sessions at once, the deadline
  and the query engine. It was not added as a repository test: it needs one more service.
- **Task 17** can be built on top without changing anything: the contract did not change. It only
  has to know that the session accepts a read and nothing more (not `explain` either).
- Migration 0019, the `materialization-columns` document with its schema version, the
  texts in es and en, and the TypeScript rules are fine.

Open, to decide:

- **The migrations' lock.** `packages/db/src/migrate.ts` uses an advisory lock of the
  database with a fixed number, and a query of the store can take it. A starting instance
  waits as long as that query lasts; through an intermediary in transaction mode, as long as the
  intermediary's connection lasts. It was not touched: it is F0's and changes how the app migrates. Proposal of the
  review: that the migrations take turns with a table of their own, like the store now. (Solved
  in another pending item with [ADR 0054](0054-migrations-take-turns.md).)
- **The Postgres connector** (task 5) reads in batches the same way the store did, so most
  likely a query can also take off its deadline there. It was not checked with a
  test. It would be less serious: on canceling, the connector cuts on the server, and the database affected
  is the source, not the app's. It is left for task 11.
- **Resource caps.** A read can fill disk with temporary files or write in the
  change log, within its deadline. It goes with task 24, together with the cap of connections
  per role.
- Through the catalog, besides the names, the approximate number of rows and the size of
  each table are seen. It was written in "What it costs".

## The connection intermediary and what a query leaves behind (2026-11-19)

It comes from a finding of Codex in another change. On closing, the session cleans its connection with
`discard all` (`postgres-session.ts`, in `close`). Through a connection intermediary in
transaction mode, each transaction can go to another server connection, and that `discard all`
too. What a query leaves at session level, like an advisory lock (`pg_advisory_lock`) or
a setting put with `set_config(…, false)`, stays on the server connection where it ran. It lasts
until the intermediary closes it or cleans it.

**It is accepted.** The reasons:

- **The app does not take turns with advisory locks that a query can reach.** The store uses rows of
  `mixto_data_load.mixto_lock`, and the migrations, a lock on their journal (ADR 0054). An
  advisory lock that stays taken jams neither the store nor the migrations. The exception is
  the first start, which remains open (below).
- **A setting that stays on a connection is seen only by the queries of the same files
  connection** (since ADR 0064, the role is per connection; before, of the same space). The read
  role enters with its own user, and the intermediary gives that connection only to that role (what is
  required of it, below). An advisory lock is another thing: it belongs to the whole database, not to the connection. That is
  why the reason above matters.
- **Each transaction of the session sets again what matters.** It opens with `begin read only` and
  sets with `set local` the deadline, that of the idle transaction, `search_path`, the time zone and the
  formats. A setting that stayed does not change what the next query can read or take off its
  deadline.

**What is required of the intermediary.** It opens the server connections with the user and
password of the read role, never with a shared user that then changes role: that would break
the isolation (see "The read role"). A server connection it opened for a role it uses
only for that role. And it does not pass to another client a connection with an open transaction: transaction
mode is that.

**What remains.**

- An advisory lock a query left lasts as long as the intermediary's connection, and belongs to the whole
  database. A query of any connection that asks for the same number waits up to its own
  deadline: it only makes itself wait. What the app takes with a fixed number is the first
  start (below).
- A setting a query left, like `work_mem`, is inherited by the next query of the same
  files connection on that server connection, always within its deadline.
- There is no test of this in the repository, because it needs an intermediary as a service. The
  review of task 16 passed the suite and the isolation through one, by hand.

**Open.** The first start (`apps/web/src/server/setup.ts`) takes an advisory lock with a fixed
number (`pg_advisory_xact_lock`) before looking whether there are already users, also with the start closed.
A query of the store can take that number and make each submission of the first-start form
wait, and each wait occupies a connection of the app's pool. It goes in a separate issue.
[ADR 0067](0067-first-start-takes-turns.md) closed it.
