# 0026. Postgres connector

Phase and task: F1 · 5

Date: 2026-11-18. Status: the builder's proposal, reviewed cold on 2026-11-18 (see
"Changes from the review", at the end). Task 5 of F1. What is marked as a proposal was not asked for.

The request: the reference implementation of the SQL-over-server family, with Postgres. It exercises
native parameters, read-only sessions, cancellation and schemas. It is done when it passes the
conformance suite against a container.

## Decision

**A package of its own, `@mixto/connector-postgres`** (`packages/connector-postgres`). Everything that
names Postgres lives there: the contract, the engine and the interface do not know it. It is registered
with `createPostgresConnector()`; the app registers it, in a single place (task 6). It declares `pg`,
`pg-cursor` and the repo packages it uses. (Since a later change, `pg-cursor` only runs once what does
not fit in a database cursor: [ADR 0059](0059-deadline-of-each-batch-in-the-postgres-connector.md).)

**What the manifest declares.** `sql` family, `settingsVersion` 1 (nothing to convert yet).

| Part             | Value                                                                     |
| ---------------- | ------------------------------------------------------------------------- |
| Fields           | `host`, `port` (5432), `database`, `user`, `password` (secret), `sslMode` |
| Dialect          | Names with double quotes, the quote is repeated; parameters `$1`; `LIMIT` |
| Capabilities     | `catalog`, `estimate`, `cancel`, `streaming`, `read_only_session`         |
| Requirements     | `outbound_network`                                                        |
| Does not declare | `async_jobs`: Postgres does not launch a query to collect it later        |

The destination (server, port, database, user) goes in readable fields and only the password is secret,
as ADR 0024 asks.

**How it connects.** It asks `context.network.endpoint` for the destination and connects to the
already-checked address. The name the person typed travels separately (`servername`) for checking the
certificate; if they typed a numeric address, the certificate is checked against it. Nothing reaches the
network by any other path: rule 5 of `check-deps` requires it, and a test verifies it with a policy that
blocks the destination.

**Each session starts in a fixed state**, through startup options: instants in UTC, dates in ISO format,
full-precision decimals, binaries in hexadecimal and `default_transaction_read_only`. That way the
result does not depend on how the server is configured. The UTC zone is technical, so that an instant
always comes out the same; it is not any installation's zone.

**Read-only, in three layers.** (1) The session starts in read-only mode. (2) Each query runs in
`begin read only` followed by a `select 1` that pins the mode: before the first query the server lets a
`set transaction read write` through, and this session does not let the query's author do that. (3) It
always ends in `rollback`. A write comes out as an error of class `permission`. The credential is still
the only real guarantee, and the connection test warns when it can write.

**A result is read with a server-side cursor**, in batches of the size the engine asks for, without
loading the whole thing into memory. Only the rows still missing up to `maxRows` are read. Closing a
result halfway releases the cursor and rolls back the transaction. (This changed with a later change:
the cursor belongs to the database, `declare … cursor for` and `fetch`, and the session sets the
deadlines before and after each batch. Whatever does not fit in a cursor no longer delivers rows. See
[ADR 0059](0059-deadline-of-each-batch-in-the-postgres-connector.md).)

**Values travel as parameters** and as text: the server decides each one's type from where it appears.
Results come back as text and are converted here by type (the library interprets nothing), so a large
integer, a decimal or a date arrives in the contract's single form.

| Postgres type                                | Common type                                   |
| -------------------------------------------- | --------------------------------------------- |
| `bool`                                       | `boolean`                                     |
| `int2`, `int4`, `int8`, `oid`                | `integer`                                     |
| `float4`, `float8`                           | `float` (`NaN` and infinities arrive as null) |
| `numeric`                                    | `decimal`                                     |
| `date`, `time`                               | `date`, `time`                                |
| `timestamp`, `timestamptz`                   | `datetime` (with `Z` only the zoned one)      |
| `json`, `jsonb`                              | `json`                                        |
| `bytea`                                      | `binary`                                      |
| the rest (`uuid`, arrays, intervals, ranges) | `text`, as the server writes it               |

**Canceling stops the work on the server.** When the signal fires while something is running, the
connector opens another connection and calls `pg_cancel_backend` on the first one; then it waits for
that cancellation before rolling back the transaction, so that it does not hit whatever comes next. The
session remains usable. If it cannot cancel (it cannot open the other connection, or the server answers
that the process is not its own), the connection is treated as lost and closed, and the call ends
anyway. A call that starts already canceled never reaches the server. The deadline (`timeoutMs`) is also
set on the server with `statement_timeout`, and its error comes out as class `timeout`. (Since a later
change it is set before each batch, with the time left, together with the idle-transaction deadline: a
query can no longer remove it. ADR 0059.)

**Errors.** Each server code (SQLSTATE) and each network error maps to one of the seven classes
(`errors.ts`): rejected credential, permissions or read-only session, database that does not exist,
deadline, resources, dropped connection, syntax or data that does not fit. The fixed message is ours and
repeats nothing that was sent; the original goes in `sourceMessage`. The server's error is not kept as
the cause: it has fields with data from the source.

**The connection test.** `resolve` (the network door), `connect` and `authenticate` (the library does
them together: if the server answered and was the one that refused entry, it counts as `authenticate`),
`read` and `write_check`. The version comes out as `PostgreSQL <versión>`.

**The catalog** lists tables, views, materialized views, partitioned and foreign tables in the user's
schemas (excluding system ones), only those the credential can read (including when the permission
covers only some columns: it lists those and not the others), with columns, source type, whether they
allow nulls, comment and an estimated row count. `estimate` uses the server's plan (`explain`):
estimated rows and bytes, without running anything.

**The suite.** `testing/harness.ts` (`postgresHarness`) runs it against a real Postgres: it creates a
database with a random name, loads it with the suite's data, creates three accounts with random
passwords (one that reads, one that writes and one without permissions) and drops everything when done.
It goes through the real network door. `TEST_DATABASE_URL` points to an account that can create
databases and accounts. Continuous integration runs it against the Postgres container it already uses
for tests.

## Proposals (they were not asked for)

- **A separate package**, not a folder inside `@mixto/connectors`. That way adding or removing a
  connector does not touch the contract, and rule 5 of `check-deps` already covers it
  (`@mixto/connector-*`).
- **`pg-cursor` as a new dependency**, besides `pg` (which `@mixto/db` already uses). It is what gives
  real batches with native parameters, and a read-only query that the server rejects with the
  permissions code.
- **Connection encryption**: three options, defaulting to the strictest, which encrypts and verifies the
  certificate. Anyone connecting to a server without a valid certificate chooses the one that does not
  verify or the one that does not encrypt, and the form says so.
- **`estimate` with the server's plan**, although the plan only required it for the warehouse. It is
  cheap and the interface can show it.
- **Not declaring `async_jobs`.** Task 11 (long queries through the queue) does not rely on this
  connector to collect results later: a long query runs in a session the engine keeps open.
- **What "it can read" means in the test.** It only fails if there are tables or views and the
  credential can read none. An empty database passes.
- **What "it can write" means.** Being a superuser, being able to write everything
  (`pg_write_all_data`), being able to write to some table or being able to create objects in some
  schema.
- **Anything with no common type arrives as text** (`uuid`, arrays, intervals): it is what the server
  writes, with no guessed structure.
- **The `select 1` that pins the transaction's mode** (see above).
- **The harness creates and drops databases and accounts** on the test server, and each name carries a
  random suffix so that two runs at once do not clobber each other.

## What it costs

- Canceling uses one more connection, with the same credential. On a server with no free connections the
  cancellation fails and the connection is lost (the query still ends at its deadline, which since a
  later change cannot be removed: ADR 0059).
- The session is a single connection. Whoever manages it (the engine, task 9) decides how many to open.
- A `set_config` inside a query does not carry over to the next call: it is undone with the transaction
  (there is a test). A `set` no longer runs as a query: it is not a read (ADR 0059). What does stay in
  the session, even when the transaction is rolled back, are non-transactional locks
  (`pg_advisory_lock`) and prepared statements (`prepare`). The engine must let only read queries
  through (task 9's filter), and this session is no substitute for it.
- Closing a session with a call in progress, without canceling it first, ends the call, but the server
  carries on with the query until it finishes or its deadline expires (which the query cannot remove
  since a later change, ADR 0059).
- The certificate of a server with its own authority is only accepted if the installation has that
  authority (`NODE_EXTRA_CA_CERTS`); there is no field to upload it. That is left pending.
- Arrays and composite types arrive as Postgres text, which the person must interpret or convert in the
  query (`to_json`).
- The catalog's `rowCount` is the server's statistics estimate, and is missing until the table has been
  analyzed.

## For the tasks that follow

- **Task 6.** It registers the connector with `createPostgresConnector()` in a single place in the app.
  The form comes from the manifest: `advanced` collapses `sslMode`, and the selector has three options.
- **Task 7 (catalog).** `introspect` returns the whole catalog up to `maxResources`: for a source with a
  thousand tables, the catalog snapshot goes through there; the contract still has no way to ask for
  only a part.
- **Task 9 (engine).** `rowLimit: "limit"`: the engine can add `LIMIT`; this connector still stops
  reading when it reaches the limit. A query with its own `LIMIT` is the engine's business.
- **Tasks 15, 17 and 18.** This package and its harness are the example of how to write a connector that
  passes the suite against a real service.

## How it is tested

- `conformance.test.ts` runs the whole suite against Postgres: 21 checks pass and the jobs one is
  skipped, since the connector does not declare it.
- `postgres.test.ts` (35 tests, 22 before the review): writes rejected with a credential that can write,
  including `select … for update` and `set transaction read write`; canceling a query running on the
  server (`pg_sleep`), with the session still serving and no work left behind; the deadline on the
  server; a call that starts canceled; a session that handles one call at a time; closing with an open
  result; `maxRows`; a result with no rows but with its columns; types with no common type and types
  that cannot be represented; the catalog (with and without permission); the estimate; each step of the
  connection test, a database that does not exist, encrypting and verifying against a name the
  certificate does not have, and a destination the network door does not let through; and that a wrong
  password does not appear in the diagnosis.
- `errors.test.ts` and `values.test.ts` (39): each server code and each network error, and the
  conversion of each type.
- It was run against a local Postgres 16 and against a `postgres:16` container.

## Changes from the review

Cold review on 2026-11-18, in a PR on the task's branch. The condition is met: the suite passes against
a `postgres:16` container, 21 of 22. The missing one is `async_jobs`, skipped with its reason written in
the report ("the connector does not declare async_jobs"): it is not a gap, since the connector does not
declare that capability and the session does not provide its methods (`session_methods` checks it). The
automatic reviewer did not review this PR (it was a draft): it left no findings.

The review tested the connector with things the suite does not send. What it found was closed, and each
new test fails with the previous code.

**Serious failures**

- **A `COPY … TO STDOUT` query brought down the whole process.** The server answers with a copy and the
  library's cursor has nothing to receive it with: the error escaped from every call. Anyone who could
  write a query could bring the app down. Now the session rejects it with an error of class `syntax`. A
  copy already started can only be stopped by releasing the connection, so that session is lost and
  another is opened.
- **Closing a failed result late hung for five seconds and lost the session.** If a query failed halfway
  (a division by zero in the second batch) and the reader did anything else before closing, the close
  waited for a server response that had already gone by. The same happened, with the same five seconds,
  when closing the session with a call in progress, when the server cut the connection and when a
  canceled query could not be stopped. Now a failed cursor is not closed again on the server, and with
  the connection lost nothing is waited for.

**Other failures**

- **A cancellation that failed was taken as successful.** The server answers "no" when the process does
  not exist or is not its own, and that answer was not checked: the canceled call kept waiting for the
  query to finish by itself. Now that "no" counts as not having canceled, and the five-second deadline
  covers the whole request, not just the connection.
- **A very long deadline broke every query.** With `timeoutMs` over 2,147,483,647 (or no cap) the server
  rejected the transaction and every query came out as malformed. Now it is trimmed to the server's cap.
- **Permissions granted column by column did not count.** With an account that can only read some
  columns, the connection test said it could read nothing and the catalog did not list the table. Now it
  counts, and the catalog lists only the readable columns.
- **Canceling the connection test.** Canceled while connecting, it came out as a failed step, and after
  connecting it did not check the signal: if the server stopped answering, the connection stayed open.
  Now it comes out with the canceler's reason and releases the connection.
- **The failing step.** A server that answers but refuses entry (no permission on the database,
  connection limit) came out as a `connect` failure. Now it is `authenticate`: the server was reached,
  which is what the administrator needs to know.
- **The certificate and the typed address.** If the person typed a numeric address, the certificate was
  checked against the address connected to. Today they are the same; with a transport in between
  (ADR 0022) they would not be. Now it is always checked against what was typed.

**What had no test.** Encryption was never tested against a server that encrypted: the tests' server
does not, and the form's default is to encrypt and verify. `postgres.tls.test.ts` (8 tests) puts a fake
server in front of it that negotiates encryption: it verifies against the typed name, rejects another
name and an unknown authority, accepts without verifying when asked, and cancels a query through a
connection that is also encrypted.

**Proposals of the review** (not requested; they apply by default):

- Column permissions count as being able to read, and the catalog lists only those columns.
- A server rejection on entry is reported in the `authenticate` step.
- A copy is rejected by releasing the connection, instead of letting it finish and discarding what was
  received.
- Rule 5 of `check-deps` does not apply to a connector's test files (`*.test.*`): a test needs to bring
  up fake servers on the machine itself. The test helpers (`testing/`) remain under the rule.

**What was reviewed and left as it was**: the destination goes in readable fields and only the password
is secret (ADR 0024); the session asks the door for its destination once and cancels through that same
address, so the cancellation cannot land on another server (ADR 0025); the library does not resolve
names or discover servers on its own, because it receives a numeric address; the three read-only layers
(no single statement manages to write or change the mode); values travel as parameters; fixed messages
repeat nothing that was sent.

**Open, besides what is noted above**

- **A connection intermediary in front of the server.** If it does not accept the startup options, the
  connection fails. And canceling through another connection does not reach the query's process: the
  call ends, but the session is lost and the server keeps going until the deadline. Canceling with the
  protocol's own request would solve it; that request travels unencrypted.
- **A parameter with no context that gives it a type is taken as text**: `$1 < $2` with 10 and 9
  compares texts. Giving every parameter a type breaks legitimate comparisons (a text against a `uuid`
  column), so it is left to the engine (task 9): writing the conversion into the query when the
  parameter is not compared with a column.
- Whatever does not fit the common type arrives as null, without warning: dates before Christ or after
  the year 9999, `24:00:00`, infinities and `NaN`, also in `numeric`.

## A later change (2026-11-19)

A query could remove its deadline with `set_config('statement_timeout', '0', true)` and keep reading in
batches without it, even after being canceled if the cancellation did not get through. Also, `estimate`
accepted several statements and could thereby escape read-only. It is all in [ADR
0059](0059-deadline-of-each-batch-in-the-postgres-connector.md). In short:

- the result is read with a database cursor (`declare … cursor for`, `fetch`), with the deadlines set
  before each batch and the idle-transaction one also at the end of each batch;
- since version 17, `transaction_timeout` is set to 0 before each batch and when it finishes; the value
  the source's administrator set is read on opening and the session counts it in its deadline;
- each batch request carries a copy of the query as a line comment, with line breaks removed, so that
  the source's administrator still sees it in `pg_stat_activity`. Since the review it goes at the end of
  the `fetch`, inside a prepared statement: the query author's text never travels in a request that
  accepts several statements;
- whatever does not fit in a cursor runs once, so that the server reports its error, and never delivers
  rows: `show`, `explain` or `set` no longer run as a query;
- `estimate` and the catalog always send a single statement, and `estimate` has a deadline;
- with no time left, the deadline is set to the minimum: a call never runs without a deadline.
