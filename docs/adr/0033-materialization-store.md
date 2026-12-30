# 0033. Materialization store with an isolated role

Phase and task: F1 · 16

Date: 2026-11-18. Status: the builder's proposal, reviewed (see "Changes from the review"). Task 16 of
F1. Anything marked as a proposal was not requested.

> **Note (ADR 0064).** The store is no longer per space but per connection: a `mixto_data_c_<conexión>`
> schema and a role for each connection, and the contract receives the connection (`StoreOwner`).
> `dropWorkspace` was replaced by `dropConnection`, and the table of names below is that of the previous
> format, which the store converts on its own. The rest (the isolated credential, its key, the verified
> isolation) stays the same.

The request: the place where data that does not live in a SQL source (a file, a spreadsheet, an API) is
copied, to query it with SQL. It is used by task 17 (a file of a million rows queried with SQL) and
later by 22 and 23. It runs with an isolated database role. It is done when a test proves that the role
cannot read the configuration tables. It has to work in server mode and in serverless, without a fixed
provider.

## Decision

### A contract, an implementation in the app's database

`MaterializationStore` (`packages/platform/src/materialization/types.ts`) is one more adapter, like the
cache and the files (ADR 0012): its contract, an implementation and a conformance suite
(`describeMaterializationStoreConformance`, in `@mixto/platform/testing`). Today's implementation lives
in the app's own Postgres database: it adds no service, works the same in both modes and ties you to no
provider. An embedded analytical engine remains a possible second implementation, without touching the
store's users.

The contract has two paths with different credentials:

- **Writing** (`replaceTable`, `dropTable`, `dropWorkspace`): the app, with its own credential. It
  checks the names itself and the values travel separately from the statement text.
- **Reading** (`openSession`): an isolated credential per space. The SQL a person writes runs through
  it, so the credential is the guarantee.

### The read role: one per space, with its own entry

The simplest option was tried first, `SET ROLE` to a role with no permissions on the app's connection,
and it does not work: a query can undo it within the same statement.
`select set_config('role', 'none', true), query_to_xml('select * from <tabla de configuración>', …)`
returned the table. A connection that logged in as another user has nothing to go back to: that same
attempt, `set role`, `set session authorization` and `pg_read_file` all failed for lack of permission.

So each space has a database role that logs in with its own password (`LOGIN`), and a schema of its own:

| What                          | Name                                                    |
| ----------------------------- | ------------------------------------------------------- |
| The space's tables            | `mixto_data_<identificador del espacio sin guiones>`    |
| Where loads are built         | `mixto_data_load` (the role cannot see it)              |
| What the app takes turns with | `mixto_data_load.mixto_lock` (the role cannot reach it) |
| The read role                 | `mixto_reader_<24 hex de sha256(base, espacio)>`        |

The role's name includes the database because roles belong to the whole server: a copy restored
alongside, or the test databases, do not collide. The role is
`NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`, with
`default_transaction_read_only = on`. It only has `USAGE` on its schema and `SELECT` on its tables.

One per space (proposal: the plan asked for "an isolated role"). With a single one for all, a query from
one space could read another's tables. F6 adds several spaces per installation "without anything
crossing over", and this already meets that.

### The role's password

It is not saved anywhere. It is derived from `AUTH_SECRET`:
`HMAC-SHA256(sha256("mixto/materialization-role/v1:" + AUTH_SECRET), "password\0" + rol)`. It reaches
the database already turned into its SCRAM-SHA-256 verifier (`scram.ts`), so the password does not
appear in the text of `CREATE ROLE` or in the server log. There are no new variables.

If the database rejects the password on connecting (`28P01` or `28000`), the store prepares the space
again and retries once. That covers a database restored on another server, a role deleted by hand or a
changed `AUTH_SECRET`.

### Preparing and checking, and not opening if something does not match

The app prepares a space's place the first time it uses it and again every hour (`prepare` in
`postgres.ts`). It creates or updates the role and its password, creates the schemas and grants the
permissions. It does so in one transaction, and so that two instances do not collide each one first
takes a row of the `mixto_data_load.mixto_lock` table (`select … for update`): one per space and another
for the whole store. It can be repeated without changing anything.

The database's advisory locks (`pg_advisory_lock`) are not used for this. Anyone who connects can take
them, including a person's query, and they also show up in `pg_locks` while the app holds them. A row of
a table the read role cannot reach cannot be taken from a query. The other precautions:

- every wait of the app for a row or a table has a deadline (`lock_timeout`, 30 seconds);
- the session releases everything the query may have left on the connection, including any advisory
  locks it may have taken (`discard all`), before returning it to the pool.

It then checks in the database that the role is isolated (`isolation.ts`), asking for its effective
permissions with `has_*_privilege`. That way it also counts what is granted to everyone (`PUBLIC`), what
is granted per column and what is inherited. These are problems:

- an extra attribute;
- being a member of another role (for example `pg_read_all_data`);
- owning something;
- being able to read any table, view or sequence outside its schema, or to write within it;
- being able to create in a schema or in the database;
- using another space's schema or the loading one;
- being able to run a `SECURITY DEFINER` function outside the catalog;
- having `lo_compat_privileges` on.

If there is any problem, the store opens no sessions. The reason goes to the operator's log, and the
response says `config_invalid` with `reason: "store_not_isolated"`. Without permission to create roles,
it says `reason: "store_unavailable"` with `problem: "cannot_create_roles"`. The rest of the app keeps
working.

The app's credential needs `CREATEROLE` or to be a superuser. In server mode the database user is
already a superuser, and managed Postgres services usually give the main user `CREATEROLE`. It was
documented in `docs/installation.md` and `docs/deployment/serverless.md`.

**Open, for the team.** The check was only run against the usual Postgres 16 (the official image, the
same one CI uses). A managed Postgres that ships its own objects readable by everyone, helper
`SECURITY DEFINER` functions or `CREATE` on `public` would leave the store permanently "not isolated",
and the app cannot fix that on its own. No provider can be checked from here. If it happens, the log
says so: `materialization.store_not_isolated` carries the list of problems, each with its class (`kind`)
and the object (`object`). The operator can revoke that permission, or a decision is made on which of
that provider's objects are accepted. Today the objects that come with an installed extension are
already left aside.

### Loading: building apart and swapping at once

`replaceTable` does the following:

1. Creates a table in `mixto_data_load` and fills it in batches of 5000 rows or 8 MB: one text array per
   column, with `unnest` and each type's conversion done in the database.
2. Analyzes it.
3. In a short transaction, moves it to the space's schema, drops the previous one, gives it the name and
   grants `SELECT` to the role.

A querying user sees the previous table or the new one, never a half-built one. If the load fails, is
canceled or exceeds `maxRows`, the previous one stays and the half-built table is deleted. One left over
from a crashed process is deleted after 24 hours. The swap waits at most 30 seconds for queries reading
the previous table to finish.

Each value is checked with `isCommonValue` before being sent. If a value is not in the right form, the
fault lies with whoever supplies the rows: it comes out as `internal`, without the value. If it has the
right form but does not fit (an integer of more than 64 bits, a text with the null character), it is a
`configuration` fault: it is fixed by choosing another type.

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

A date-and-time column takes the form of its first non-empty value (ADR 0022): an instant if it ends in
`Z`, without a zone if not. Mixing the two is a `configuration` error. If the column is empty for the
first thousands of rows and instants arrive later, it is changed without losing anything, because
everything up to then was empty. Dates and times are kept to the microsecond; anything finer is rounded.

Names: they are saved as they are and always quoted. Not accepted:

- empty or longer than 63 bytes (the database would truncate them without warning);
- containing control characters;
- repeated within a table;
- tables starting with `pg_` (the catalog is searched first);
- columns with the name of a system column (`xmin`, `ctid`, …).

Up to 1000 columns.

### Reading: a session with the shape of a SQL connector

`openSession(espacio)` returns something with `introspect`, `execute` and `close`, like a session of a
SQL-family connector. `executeQuery` in `@mixto/query` uses it the same way (there is a test). Each
query runs in `begin read only`, which sets with `set local`:

- the deadline for each statement and for an open transaction that sits idle;
- `search_path` to the space's schema, so you write `select … from ventas`;
- `TimeZone` UTC, `DateStyle` ISO and `bytea_output` hex;
- `extra_float_digits` and `cursor_tuple_fraction`.

Nothing is set on connect. That is why it works through a connection intermediary in transaction mode
(serverless).

The query goes inside a database cursor: `declare "mixto_read" no scroll cursor for <consulta>`, always
sent as a prepared statement. This means that:

- it can only be a read (`select`, `with`, `values`, `table`). Nothing else even runs: `set`, `do`,
  `commit`, `prepare`, `listen`, `lock`, `explain`, `copy`. The engine already required that with its
  filter; here the database enforces it;
- it cannot carry two statements, with or without values;
- the transaction is always ended by the session, never by the query.

The result is fetched in batches (`fetch`) and converted with the same type table as the Postgres
connector (ADR 0026). Before each batch the session sets the deadline again, with the time remaining.
This is necessary: the database restarts the deadline on each batch, with whatever value it has at that
moment, and a query can change it (`set_config('statement_timeout', '0', true)`). That way no batch runs
without a deadline. The catalog lists only the space's tables, with path `[tabla]`.

It declares `catalog`, `streaming` and `read_only_session`, without `cancel` or `estimate`. Canceling
releases the connection, and whatever was running on the server ends at its deadline. Closing the
session with a call still in progress discards the connection instead of returning it to the pool. (This
changed with [ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md): when releasing the
connection, the pool also asks the database to stop what was running; if the request does not arrive, it
ends at its deadline. The idle deadline is set again after each batch.)

There is one pool per role, with at most `DATABASE_POOL_MAX` connections, which are closed after ten
seconds of disuse. The address is that of `DATABASE_URL` with the role's user and password. (This
changed with [ADR 0045](0045-shared-connection-cap-for-the-store-and-tests.md): today there is a single
pool for all roles, with at most `DATABASE_POOL_MAX` connections among all of them; a connection still
serves only its role.)

### The account: table `materialization` (migration 0019)

One row per table in the store:

- `table_name`, unique within the space;
- the connection it comes from;
- `status`: `loading`, `ready` or `failed`;
- `columns`: the `materialization-columns` document, with its schema version, its frozen schema and its
  example;
- `row_count`, `source_fingerprint` and `refreshed_at`;
- the load in progress, with `load_id` and `load_started_at`;
- the last error, as `toSourceErrorData`.

The database's rules:

- `columns`, `row_count` and `refreshed_at` go together;
- there is an error if and only if the status is `failed`;
- a load in progress has a number and a time.

The connection cannot be deleted while it has materializations: there is no cascading delete.

`materialize` and `removeMaterialization` (`service.ts`) keep the row and the store consistent. A load
takes the name, loads and leaves the row `ready`, or `failed` with the error and the previous data still
visible. Another connection cannot take someone else's name (`table_taken`), and two loads are not
started at once (`loading`). A load that has been running for more than an hour is considered abandoned
(the process running it died), and another can take its place. A load cuts itself off at 50 minutes,
even if the source does not answer: that way a load that kept running never puts its table on top of a
newer one's, with a margin for clocks that do not quite agree across instances. Removing deletes the
store's table first and then the row. (This changed with [ADR
0069](0069-cancellation-with-its-row-and-on-the-server.md): the table and the row are removed together,
in one store transaction.) Both are recorded in the audit (`materialization.refreshed`,
`materialization.deleted`), with names and counts, never values.

### Copies and restoring

The `mixto_data_*` schemas go into the database backup like any table. The roles do not, and `backup.sh`
and `restore.sh` do not copy permissions (`--no-owner --no-privileges`). On starting again, the app
prepares each space again: it creates the role if missing, grants it permissions and checks again. There
is a test that removes the permissions and starts another instance.

## Proposals (not requested)

- A role and a schema per space, instead of one role for the whole store.
- The password derived from `AUTH_SECRET` and sent as a SCRAM verifier.
- The isolation check in the database each time a space is prepared, closing if it fails.
- Preparing again every hour and when the password fails.
- The service with the `materialization` table, the `materialization-columns` document and the audit
  actions, which task 17 uses as is.
- Cutting off a load at 50 minutes so it does not overwrite a newer one.
- The lock precautions: a table of our own that the role cannot reach, a deadline and cleaning the
  connection when the session closes.
- `dropWorkspace`, for when a space is deleted (F6).

## What it costs

- The app's credential needs `CREATEROLE`. Without it there is no store.
- In serverless, the connection intermediary has to accept users it does not have configured. If it does
  not, the store is unavailable. The way out would be a separate address for the store
  (`MATERIALIZATION_DATABASE_URL`), which was not added.
- Changing `AUTH_SECRET` changes every role's password. While instances with the old secret and the new
  one coexist, each sets its own again when the other's fails. It sorts itself out once all have the new
  one.
- Each space with open queries uses its own connection pool. Many active spaces at once add up to more
  database connections. (Not any longer: ADR 0045. Spaces now share a cap, and the cost is that when the
  cap is full they wait their turn.)
- Canceling does not stop anything on the server: the query carries on until its deadline. (Not any
  longer: [ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md).)
- Dates and times finer than a microsecond are rounded.
- A role changed by hand, or a permission granted to everyone after preparing, is noticed at most an
  hour later, at the next check.
- **The data is isolated; the names and sizes are not.** The read role can read the system catalog, like
  any Postgres user. There it sees, for every table in the database (configuration ones and those of
  other spaces, with each space's identifier in its schema name):
  - the names of the tables and columns, and their constraints;
  - roughly how many rows each one has (`pg_class.reltuples`, `pg_stat_all_tables`);
  - how much space it takes (`pg_relation_size`).

  It does not see a single row. Column statistics (`pg_stats`) only show what the role can read. Hiding
  the rest too would require one database per space.
- A query can keep one of its tables being read while it runs, and so make that table's swap wait up to
  the 30-second deadline (no data is lost, that load fails).
- **The database's advisory locks cannot be taken away from anyone.** A query can take one
  (`pg_advisory_lock`) and hold it while it runs. The store no longer uses them, but the migrations do
  (`packages/db/src/migrate.ts`, with a fixed number): a query can make a starting instance wait, at
  most as long as the query lasts. Through a connection intermediary in transaction mode it can be
  longer: the lock stays on an intermediary connection that the session does not manage to clean, and
  that connection keeps it. It remains open (see "Changes from the review"). (This changed with [ADR
0054](0054-migrations-take-turns.md): the migrations no longer use an advisory lock; they take turns
  with a lock on their journal, which the read role cannot reach. What is accepted about the
  intermediary is at the end, in "The connection intermediary and what a query leaves behind".)
- A read query can still make the database work: fill the disk with temporary files while sorting, or
  write to the change log (`pg_logical_emit_message`). Always within its deadline. The caps go with
  task 24.

## For the tasks that follow

- **17 (file of a million rows):** read the file with its connector and call
  `materialize(db, getMaterializationStore(), { workspaceId, connectionId, table, columns, rows, sourceFingerprint, maxRows, actorId })`.
  `rows` is an iterable of batches, one at a time, which does not load the whole file. In
  `query-run.ts`, `connectorOf` today rejects anything not of the `sql` family. For a materialized
  connection, open `store.openSession(workspaceId)` and pass `store.dialect` and `store.capabilities` to
  the engine. The rest of the nine steps stays the same. Task 17 also has to:
  - decide the table name the person sees and how they write it. A name with capitals or spaces goes
    between double quotes.
  - before deleting a connection, remove its materializations with `removeMaterialization`. Today the
    foreign key prevents it, and the delete returns a database error.
  - build the screens: status, last load and error.
  - know that the session only accepts a read (`select`, `with`, `values`, `table`): that is what the
    engine's filter already requires.
  - Measured here: a million rows of five columns loads in about 2.4 seconds and takes 73 MB in the
    local Postgres; grouping over them takes 0.13 seconds.
- **22 and 23:** the same, with their connector. One table per source resource, with whatever name each
  one decides.
- **11 (queue and concurrency):** the per-connection limits apply the same way. Stopping the query on
  the server on cancel (with `pg_cancel_backend` from the same role) is left for when the queue needs
  it. Meanwhile, whatever keeps running ends at its deadline, which the query can no longer remove for
  itself. (Done in [ADR 0069](0069-cancellation-with-its-row-and-on-the-server.md), with the protocol's
  cancel request rather than `pg_cancel_backend`.)
- **19 (retention):** the `materialization` error saves the source's message, which may repeat a value.
  The same rule as for `query_run` applies.
- **24 (installation limits):** a connection cap per role (`ALTER ROLE … CONNECTION LIMIT`) and a cap on
  tables or bytes per space, if needed.
- **S15 (encryption at rest and expiry of materializations):** `refreshed_at` and `created_at` are in
  the row. Expiring is `removeMaterialization`. Encryption at rest is the database's.
- **F6 (several spaces):** one space's data can no longer be read by another; the names of its tables
  can be seen from the catalog (see "What it costs"). If that is not enough, the way out is one database
  per space. When a space is deleted, call `dropWorkspace`. Today the `materialization` row is
  cascade-deleted with the space, but the schema and the role remain.

## How it is tested

In `packages/platform/src/materialization/`, against a real Postgres (each file's test database):

- **The done condition** (`postgres.test.ts`, "el rol de lectura de un espacio"):
  1. It walks the database catalog and takes every table, view or sequence outside the space's schema
     and the system catalog. There are more than 20: `connection_secret`, `user`, `audit_log`,
     `drizzle.__drizzle_migrations` and another space's table, among others.
  2. For each one, it checks that the role has no permission and that a real `SELECT` through the
     store's session fails for lack of permission.
  3. Control: the same session does read its own table.
- **Escape attempts**, each one fails:
  - `set_config('role', 'none')` with `query_to_xml`;
  - `set_config('role', 'postgres')` and `set session authorization`;
  - `pg_authid`, `pg_read_file` and `lo_import`;
  - `table public.connection_secret`;
  - another space's table, qualified with its schema;
  - inserting, creating a temporary table and turning off read-only;
  - two statements in one.

  The review brought the list to 40 attempts (see "Changes from the review"). The role's password is not
  visible in the catalog.
- **Login**: with a wrong password, the database rejects the role (`28P01`). It is the negative control
  showing that the tests exercise the password and not a database that lets you in without it. And a
  lock a query takes is gone after the session closes.
- **The password**: with three provoked failures (a query without permission, a role that stops being
  isolated and a preparation that does not finish), the password and its verifier do not appear in the
  log or in the errors, or in `materialization`, `audit_log` or `app_setting`. Control: with that same
  password you can get into the database from outside the app.
- **What a query cannot leave behind** (from the review): removing its deadline, leaving something
  running without a deadline on cancel, an open transaction that nobody finishes reading, a connection
  returned to the pool with a call in progress, something saved on the connection for the next session,
  and the app's locks.
- **The check**: nine extra permissions, set by hand:
  - being a member of `pg_read_all_data`;
  - a configuration table, or a column, granted to the role;
  - a table granted to everyone;
  - another space's schema;
  - creating in `public`;
  - writing in its tables;
  - a `SECURITY DEFINER` function;
  - `CREATEDB`.

  Each one is detected, and another instance of the store opens no sessions.
- **Preparing**:
  - with a credential that only has `CREATEROLE` (not superuser), it works end to end;
  - without it, it reports `cannot_create_roles`;
  - after the permissions are removed, as by a restore, another instance puts them back;
  - with the password changed from outside, it still gets in;
  - two instances at once do not collide;
  - `dropWorkspace` leaves no schema or role.
- **The conformance suite** (12 cases):
  - the ten types round-trip;
  - the catalog;
  - replacing;
  - a load that fails halfway leaves the previous one;
  - values that do not fit;
  - the form of dates and times;
  - the row cap;
  - canceling;
  - another space is not visible;
  - the session does not write;
  - deleting;
  - names that are not valid.
- **With the engine**: `executeQuery` over the session, with parameters and limits, plus the deadline
  and cancellation.
- **`service.test.ts`**:
  - the row, the versioned document and the audit;
  - `table_taken`, and `loading` while another load runs;
  - a load that exceeds its deadline is cut off even if the source does not answer, and leaves the
    previous data;
  - an abandoned load (the row taken two hours ago) is taken over, and what remains in the store is the
    new load's;
  - a failed load saves the error and keeps the data;
  - checking the request;
  - removing;
  - another space;
  - a connection with materializations cannot be deleted.
- `scram.test.ts`: the form of the verifier.
- The tests create server-wide roles and delete them when done, after deleting their database.

## Changes from the review (2026-11-18)

Another session reviewed the store from scratch, trying to break out of the isolation. It ran more than
200 purpose-built statements through the store's session: changing role or session, system functions,
server files, `COPY`, large objects, extensions, XML, catalog views, sequences, the `public` schema,
`search_path`, comments, names with quotes, multiple statements, and what stays on the connection when
it goes back to the pool. It also ran the conformance suite and the isolation tests through a connection
intermediary in transaction mode, with the read roles going through it. The tests and the repository's
checks passed before it started.

**No query read a row of a configuration table or of another space.** The role with its own login holds.
What was found is of another kind: ways a query could leave the app out of service. Each one was first
written as a failing test, and then fixed.

- **A query could remove its deadline and keep running forever on the app's database (serious).** The
  database restarts the deadline on each batch of rows, with whatever value it has at that moment, and a
  query can change it: `select set_config('statement_timeout', '0', true), …`. After the first batch,
  the rest ran without a deadline. In the test, a query with a 1.5 second deadline slept for 30. If
  whoever requested it canceled, the app released the connection and the process carried on in the
  server, holding its tables. Each such query left a database connection busy, the database being the
  app's own, with a fixed number of them. Now the query goes inside a database cursor
  (`declare … cursor for`), and the session sets the deadline again before each batch (`fetch`), with
  the time remaining. It also sets how long an open transaction can sit idle. The session no longer
  depends on `pg-cursor`.
- **Anything that is not a read no longer runs.** Before, `prepare`, `listen`, `commit`, `do`,
  `lock table` and `set` went through the session. They read nothing of anyone else's, but a prepared
  statement stayed on the connection for the next session of the same space, and `commit` ended the
  transaction the session believed it had open. Inside the cursor, the database rejects them all. As a
  side effect, the guard against `COPY` is no longer needed.
- **A query could jam the whole store by taking its locks (serious).** The lock numbers were derived
  from the secret so that nobody could guess them, but they show up in `pg_locks` while the app holds
  them. In the test, one space's session read them there and took them, and another instance could not
  prepare another space: `store_unavailable`. The store-wide lock affected every space. Now the app
  takes turns by locking rows of `mixto_data_load.mixto_lock`, which the read role cannot reach.
- **Closing the session with a call in progress returned the connection to the pool with its transaction
  open**, and the next session of the same space picked it up. Now that connection is discarded.
- **On close, the session cleans the whole connection** (`discard all`), not just the locks. If an open
  transaction remained, that fails and the connection is discarded.
- The escape test went from 13 to 40 attempts, and there is a new test that the role's password does not
  show up in the log, in errors or in the tables.

Two things the review added that did not come from a finding (proposal):

- **An open transaction that sits idle also has a deadline** (`idle_in_transaction_session_timeout`, the
  same as the query's). If whoever is reading a result stops halfway without closing (a serverless
  function that freezes, for example), the database closes that transaction on its own and releases the
  table, which would otherwise keep a load's swap waiting. It has its test.
- **The cursor is planned like any query** (`cursor_tuple_fraction = 1`). By default the database plans
  a cursor to deliver the first rows quickly, and here every row requested is read. No test: it is a
  performance setting.

Measured again with the new session, on the local Postgres: a million rows of five columns loads in 2.3
seconds, grouping over them takes 0.1 seconds and reading 100,000 rows, 0.13.

Reviewed, with no change:

- **The role's password.** It is not saved, and does not appear in the log, in errors or in the audit
  (there is a test). The key it derives from uses its own prefix (`mixto/materialization-role/v1:`),
  different from that of the other two keys derived from `AUTH_SECRET`, so knowing one password says
  nothing about the others or about the secret.
- **The two modes.** Nothing is set on connect. Through an intermediary in transaction mode, the
  conformance suite, the isolation between two spaces with 40 sessions at once, the deadline and the
  query engine all passed. It was not added as a repository test: that needs one more service.
- **Task 17** can be built on top without changing anything: the contract did not change. It only needs
  to know that the session accepts a read and nothing else (not even `explain`).
- Migration 0019, the `materialization-columns` document with its schema version, the texts in es and
  en, and the TypeScript rules are fine.

Open, to be decided:

- **The migration lock.** `packages/db/src/migrate.ts` uses a database advisory lock with a fixed
  number, and a store query can take it. A starting instance waits as long as that query lasts; through
  an intermediary in transaction mode, as long as the intermediary's connection lasts. It was not
  touched: it belongs to F0 and changes how the app migrates. Proposal of the review: have migrations
  take turns with a table of their own, as the store does now. (Resolved in another open item with [ADR
0054](0054-migrations-take-turns.md).)
- **The Postgres connector** (task 5) reads in batches the same way the store did, so a query can most
  likely remove its deadline there too. It was not checked with a test. It would be less serious: on
  cancel, the connector stops the query on the server, and the database affected is the source, not the
  app's. It is left for task 11.
- **Resource caps.** A read can fill the disk with temporary files or write to the change log, within
  its deadline. It goes with task 24, along with the connection cap per role.
- Besides names, the catalog shows the approximate row count and size of each table. It was noted in
  "What it costs".

## The connection intermediary and what a query leaves behind (2026-11-19)

This comes from a finding by Codex in another change. On close, the session cleans its connection with
`discard all` (`postgres-session.ts`, in `close`). Through a connection intermediary in transaction
mode, each transaction can go to a different server connection, and so can that `discard all`. What a
query leaves at session level, such as an advisory lock (`pg_advisory_lock`) or a setting made with
`set_config(…, false)`, stays on the server connection where it ran. It lasts until the intermediary
closes or cleans it.

**This is accepted.** The reasons:

- **The app does not take turns with advisory locks that a query can reach.** The store uses rows of
  `mixto_data_load.mixto_lock`, and the migrations, a lock on their journal (ADR 0054). An advisory lock
  left taken jams neither the store nor the migrations. The exception is the first start, which remains
  open (below).
- **A setting that stays on a connection is seen only by the queries of the same files
  connection** (since ADR 0064, the role is per connection; before that, per space). The read role logs
  in with its own user, and the intermediary hands that connection only to that role (what is required
  of it is below). An advisory lock is another matter: it belongs to the whole database, not to the
  connection. That is why the reason above matters.
- **Every transaction of the session sets again what matters.** It opens with `begin read only` and sets
  with `set local` the deadline, the idle-transaction one, `search_path`, the time zone and the formats.
  A leftover setting cannot change what the next query can read, or remove its deadline.

**What is required of the intermediary.** It opens server connections with the read role's user and
password, never with a shared user that then switches role: that would break the isolation (see "The
read role"). A server connection it opened for a role is used only for that role. And it does not hand
another client a connection with an open transaction: that is what transaction mode is.

**What remains.**

- An advisory lock left behind by a query lasts as long as the intermediary's connection, and belongs to
  the whole database. A query on any connection that asks for the same number waits up to its own
  deadline: it only makes itself wait. What the app takes with a fixed number is the first start
  (below).
- A setting left behind by a query, such as `work_mem`, is inherited by the next query of the same files
  connection on that server connection, always within its deadline.
- There is no test of this in the repository, because it needs an intermediary as a service. The review
  of task 16 ran the suite and the isolation tests through one, by hand.

**Open.** The first start (`apps/web/src/server/setup.ts`) takes an advisory lock with a fixed number
(`pg_advisory_xact_lock`) before checking whether there are already users, even with the start closed. A
store query can take that number and make every submission of the first-start form wait, and each wait
holds a connection of the app's pool. It goes in a separate issue. [ADR
0067](0067-first-start-takes-turns.md) closed it.
