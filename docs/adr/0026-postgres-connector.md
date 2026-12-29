# 0026. Postgres connector

Date: 2026-11-18. Status: the builder's proposal, reviewed cold on 2026-11-18 (see
"Changes from the review", at the end). Task 5 of F1. What is marked as a proposal was not asked for.

What was asked: the reference implementation of the SQL-over-server family, with Postgres. It
tests native parameters, read-only session, cancellation and schemas. It is finished
when it passes the conformance suite against a container.

## Decision

**A package of its own, `@mixto/connector-postgres`** (`packages/connector-postgres`). Everything that
names Postgres lives there: the contract, the engine and the interface do not know it. It is noted in the
registry with `createPostgresConnector()`; whoever notes it is the app, in a single place (task 6).
It declares `pg` and `pg-cursor` and the repo's packages it uses. (Since another pending item, `pg-cursor` only
runs once what does not fit in a database cursor: [ADR 0059](0059-deadline-of-each-batch-in-the-postgres-connector.md).)

**What the manifest declares.** `sql` family, `settingsVersion` 1 (nothing to convert yet).

| Part             | Value                                                                     |
| ---------------- | ------------------------------------------------------------------------- |
| Fields           | `host`, `port` (5432), `database`, `user`, `password` (secret), `sslMode` |
| Dialect          | Names with double quotes, the quote is repeated; parameters `$1`; `LIMIT` |
| Capabilities     | `catalog`, `estimate`, `cancel`, `streaming`, `read_only_session`         |
| Requirements     | `outbound_network`                                                        |
| Does not declare | `async_jobs`: Postgres does not launch a query to collect it later        |

The destination (server, port, database, user) goes in readable fields and only the password is
secret, as ADR 0024 asks.

**How it connects.** It asks `context.network.endpoint` for the destination and connects to the address already
checked. The name the person wrote travels apart (`servername`) to check the
certificate; if they wrote a numeric address, the certificate is checked against that one. Nothing goes out to the network by another path: rule 5 of `check-deps` requires it and a
test checks it with a policy that does not let the destination through.

**Each session starts fixed** with startup options: instants in UTC, dates in ISO format,
complete decimals, binaries in hexadecimal and `default_transaction_read_only`. That way the result
does not depend on how the server is configured. The UTC zone is technical, so that an instant
always comes out the same; it is not the zone of any installation.

**Read-only, in three layers.** (1) The session starts in read-only. (2) Each query runs in
`begin read only` followed by a `select 1` that fixes the mode: before the first query the
server lets a `set transaction read write` through, and this session does not let whoever writes
the query do it. (3) It always ends in `rollback`. A write comes out as an error of class
`permission`. The credential is still the only real guarantee, and the connection test
warns when it can write.

**A result is read with a server cursor**, in batches of the size the engine asks for, without
loading anything whole into memory. Only the rows missing up to `maxRows` are read. Closing a
result halfway releases the cursor and undoes the transaction. (It changed with another pending item: the cursor
belongs to the database, `declare … cursor for` and `fetch`, and the session sets the deadlines before and after
each batch. What does not fit in a cursor no longer delivers rows. See
[ADR 0059](0059-deadline-of-each-batch-in-the-postgres-connector.md).)

**Values travel as parameters** and as text: the server decides the type by the place
where each one appears. Results come back as text and are converted here by type (the
library interprets nothing), so a large integer, a decimal or a date arrive in the single
form of the contract.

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

**Canceling cuts the work on the server.** When the signal is activated while something runs, the
connector opens another connection and calls `pg_cancel_backend` on the first; then it waits for that
cut before undoing the transaction, so it does not fall on what comes next. The session remains
usable. If it does not manage to cut (it cannot open the other connection, or the server answers that that
process is not its own), the connection is given up as lost and closed, and the call ends all the same. A call that starts already
canceled does not reach the server. The deadline (`timeoutMs`) is also set on the server with
`statement_timeout`, and its error comes out as class `timeout`. (Since another pending item it is set before
each batch, with what is left, together with the idle transaction deadline: a query can no longer take it
off. ADR 0059.)

**Errors.** Each server code (SQLSTATE) and each network error goes to one of the seven
classes (`errors.ts`): rejection of the credential, permissions or read-only session, database that does not
exist, deadline, resources, connection drop, syntax or datum that does not fit. The fixed message is
ours and repeats nothing of what was sent; the original goes in `sourceMessage`. The server's
error is not saved as cause: it brings fields with the source's data.

**The connection test.** `resolve` (the network door), `connect` and `authenticate` (the
library does them together: if the server answered and it was the server that did not let in, it counts as
`authenticate`), `read` and `write_check`. The version comes out as `PostgreSQL <versión>`.

**The catalog** lists tables, views, materialized views, partitioned and foreign tables of the
person's schemas (without the system ones), only those their credential can read (also if
the permission is on some columns: it lists those and not the others), with columns, source
type, whether they admit nulls, comment and an estimated count. `estimate` uses
the server's plan (`explain`): computed rows and bytes, without running anything.

**The suite.** `testing/harness.ts` (`postgresHarness`) runs it against a real Postgres:
it creates a database with a random name, loads it with the suite's data, creates three accounts with
random passwords (one that reads, one that writes and one without permissions) and deletes everything on
finishing. It goes through the real network door. `TEST_DATABASE_URL` points to an account that can
create databases and accounts. Continuous integration runs it against the Postgres container it already
uses for the tests.

## Proposals (they were not asked for)

- **A separate package**, and not a folder inside `@mixto/connectors`. That way adding or removing a
  connector does not touch the contract, and rule 5 of `check-deps` already covers it (`@mixto/connector-*`).
- **`pg-cursor` as a new dependency**, besides `pg` (which `@mixto/db` already uses). It is what
  gives real batches with native parameters and a read-only query the server
  rejects with the permissions code.
- **Connection encryption**: three options and by default the strictest, encrypting and verifying
  the certificate. Whoever connects to a server without a valid certificate chooses the one that does not verify or
  the one that does not encrypt, and the form says so.
- **`estimate` with the server's plan**, although the plan only required it for the warehouse. It is
  cheap and the interface can show it.
- **Not declaring `async_jobs`.** Task 11 (long queries through the queue) does not count on this
  connector to collect later: a long query runs in a session the engine keeps
  open.
- **What "it can read" means in the test.** It only fails if there are tables or views and the
  credential can read none. An empty database passes.
- **What "it can write" means.** Being a superuser, being able to write everything (`pg_write_all_data`),
  being able to write in some table or being able to create objects in some schema.
- **What has no common type arrives as text** (`uuid`, arrays, intervals): it is what
  the server writes, without guessing a structure.
- **The `select 1` that fixes the transaction's mode** (see above).
- **The harness creates and deletes databases and accounts** of the test server, and the name of each one
  carries a random suffix so that two runs at once do not step on each other.

## What it costs

- Canceling uses one more connection, with the same credential. On a server without free connections
  the cut fails and the connection is lost (the query ends all the same at its deadline, which since another
  pending item cannot be taken off: ADR 0059).
- The session is a single connection. Whoever handles it (the engine, task 9) decides how many to open.
- A `set_config` inside the query does not reach the following call: it is undone with the
  transaction (there is a test). A `set` no longer runs as a query: it is not a read (ADR 0059). What does stay in the session, even if the transaction is
  undone, are the locks that are not the transaction's (`pg_advisory_lock`) and prepared
  statements (`prepare`). The engine must let only read queries through (the filter of
  task 9) and this session does not replace it.
- Closing a session with a call in progress, without canceling it first, ends the call, but the
  server goes on with the query until it finishes or its deadline expires (which the query cannot
  take off since another pending item, ADR 0059).
- The certificate of a server with its own authority is only accepted if the installation has
  it (`NODE_EXTRA_CA_CERTS`); there is no field to upload it. It goes as pending.
- Arrays and composite types arrive as Postgres text, which the person must
  interpret or convert in the query (`to_json`).
- The catalog's `rowCount` is the one the server estimates in its statistics, and is missing while the
  table has not been analyzed.

## For the tasks that follow

- **Task 6.** It notes the connector with `createPostgresConnector()` in a single place of the app. The
  form comes from the manifest: `advanced` folds `sslMode`, the selector has three options.
- **Task 7 (catalog).** `introspect` delivers the whole catalog up to `maxResources`: for a
  source with a thousand tables the catalog snapshot goes through there; asking for only a part still does not
  exist in the contract.
- **Task 9 (engine).** `rowLimit: "limit"`: the engine can add `LIMIT`; this connector still
  stops reading on reaching the limit. A query with its own `LIMIT` is the engine's business.
- **Tasks 15, 17 and 18.** This package and its harness are the example of how a connector
  that passes the suite against a real service is written.

## How it is tested

- `conformance.test.ts` runs the whole suite against Postgres: 21 checks pass and
  the jobs one is skipped, which the connector does not declare.
- `postgres.test.ts` (35 tests, 22 before the review): writes rejected with a
  credential that can write, also `select … for update` and `set transaction read write`; cutting a query
  that runs on the server (`pg_sleep`) and that the session keeps serving, without work left;
  the deadline on the server; a call that starts canceled; a session that attends one call at
  a time; closing with an open result; `maxRows`; a result without rows with its columns;
  types without a common type and those that cannot be represented; the catalog (with and without permission);
  the estimate; each step of the connection test, a database that does not exist, encrypting and
  verifying against a name the certificate does not have, and a destination the network door
  does not let through; and that a wrong password does not appear in the diagnosis.
- `errors.test.ts` and `values.test.ts` (39): each server code and each network error, and the
  conversion of each type.
- It was run against a local Postgres 16 and against a `postgres:16` container.

## Changes from the review

Cold review of 2026-11-18, in a PR on the task's branch. The condition is met: the
suite passes against a `postgres:16` container, 21 of 22. The one missing is `async_jobs` and is skipped
with its reason written in the report ("the connector does not declare async_jobs"): it is not a
gap, the connector does not declare that capability and the session does not bring its methods (`session_methods`
checks it). The automatic reviewer did not review this PR (it was a draft): it left no findings.

The review tested the connector with what the suite does not send. What it found was closed, and
each new test fails with the previous code.

**Serious failures**

- **A `COPY … TO STDOUT` query took down the whole process.** The server answers with a
  copy and the library's cursor has nothing to receive it with: the error jumped outside every
  call. Anyone who could write a query knocked down the app. Now the session
  rejects it as an error of class `syntax`. A copy already started can only be cut by releasing the
  connection, so that session is lost and another is opened.
- **Closing late a result that failed hung for five seconds and lost the session.** If a
  query failed halfway (a division by zero in the second batch) and whoever read
  did anything else before closing, the close waited for a server response that
  had already passed. The same, with the same five seconds, on closing the session with a call
  in progress, when the server cut the connection and when a canceled query could not be
  cut. Now a cursor that failed is not closed again on the server, and with the connection
  lost nothing is waited for.

**Other failures**

- **A cut that did not cut was taken for good.** The server answers "no" when the process
  does not exist or is not its own, and that answer was not looked at: the canceled call kept waiting
  for the query to finish on its own. Now that "no" counts as not having cut, and the deadline of
  five seconds covers the whole request, not just the connection.
- **A very long deadline broke all queries.** With `timeoutMs` over 2,147,483,647 (or
  without cap) the server rejected the transaction and each query came out as badly written. Now
  it is trimmed to the server's cap.
- **Permission given column by column did not count.** With an account that can only read
  some columns, the connection test said it could read nothing and the catalog did not list
  the table. Now it counts, and the catalog lists only the columns that can be read.
- **Canceling the connection test.** Canceled in the middle of connecting it came out as a step that failed,
  and after connecting it did not look at the signal: if the server stopped answering, the connection
  stayed open. Now it comes out with the reason of whoever canceled and releases the connection.
- **The step that fails.** A server that answers and does not let in (without permission on the database,
  connection cap) came out as a failure of `connect`. Now it is `authenticate`: the server
  was reached, which is what the administrator needs to know.
- **The certificate and the written address.** If the person wrote a numeric address, the
  certificate was checked against the address connected to. Today they are the same; with a
  transport in between (ADR 0022) they would not be. Now it is always checked against what was written.

**What had no test.** Encryption was never tested with a server that encrypted: the
tests' one does not encrypt, and the form's default value is encrypting and verifying.
`postgres.tls.test.ts` (8 tests) puts in front of it a fake server that negotiates
encryption: it verifies against the written name, rejects another name and an unknown authority,
accepts without verifying when asked, and cuts a query through a connection that is also encrypted.

**Proposals of the review** (they were not asked for, they go by default):

- Permission by columns counts as being able to read, and the catalog lists only those columns.
- A server rejection on entering is reported in the `authenticate` step.
- A copy is rejected by releasing the connection, instead of letting it finish and throwing away what was received.
- Rule 5 of `check-deps` does not hold for a connector's test files (`*.test.*`):
  a test needs to bring up fake servers on the machine itself. The test
  helpers (`testing/`) stay under the rule.

**What was reviewed and stayed the same**: the destination goes in readable fields and only the password is
secret (ADR 0024); the session asks the door for its destination once and cuts through that same
address, so the cut cannot fall on another server (ADR 0025); the library does not resolve
names or discover servers on its own, because it receives a numeric address; the three
read-only layers (no loose statement manages to write or change the mode); values
travel as parameters; fixed messages repeat nothing of what was sent.

**Open, besides what is noted above**

- **A connection intermediary in front of the server.** If it does not accept the startup
  options, the connection fails. And the cut through another connection does not reach the query's process:
  the call ends, but the session is lost and the server goes on until the deadline. Cutting with
  the protocol's own request would solve it; that request travels unencrypted.
- **A parameter without a place that gives it a type is taken as text**: `$1 < $2` with 10 and 9 compares
  texts. Giving each parameter a type breaks legitimate comparisons (a text against a
  `uuid` column), so it is left for the engine (task 9): writing the conversion in the query
  when the parameter is not compared with a column.
- What does not fit in the common type arrives as null, without warning: dates before Christ or
  after the year 9999, `24:00:00`, infinities and `NaN` also in `numeric`.

## Changes of another pending item (2026-11-19)

A query could take off its deadline with `set_config('statement_timeout', '0', true)` and go on
reading in batches without it, also after being canceled if the cut did not go in. Besides, `estimate`
accepted several statements and with that got out of read-only. All is in
[ADR 0059](0059-deadline-of-each-batch-in-the-postgres-connector.md). In short:

- the result is read with a database cursor (`declare … cursor for`, `fetch`), with the deadlines
  set before each batch and that of the idle transaction also at the end of each batch;
- since version 17, `transaction_timeout` is left at 0 before each batch and on finishing it; the one
  the source's administrator set is read on opening and the session counts it in its deadline;
- each batch request carries a copy of the query as a line comment, cleared of breaks,
  so that the source's administrator keeps seeing it in `pg_stat_activity`. Since the review it goes
  at the end of the `fetch`, inside a prepared statement: the text of whoever writes the query
  never travels in a request that accepts several statements;
- what does not fit in a cursor runs once, so that the server says its error, and never delivers
  rows: `show`, `explain` or `set` no longer run as a query;
- `estimate` and the catalog always send a single statement, and `estimate` has a deadline;
- without time, the deadline is left at the minimum: a call never runs without a deadline.
