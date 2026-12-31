# 0234. An account that reaches the server's files does not query

Phase and task: F1 · arreglo

Date: 2026-12-27. Status: built and reviewed. Security fix of the Postgres
connector (F1 task 5). What is marked as proposal was not approved by the team.

## The problem

The read-only session prevents writing in the tables, not reaching the server. Checked against
Postgres 16, inside `begin read only` and with the engine's read-only filter letting the
text through:

- With a superuser account, a `select` reads any file (`pg_read_file`,
  `pg_read_binary_file`), lists folders (`pg_ls_dir`, `pg_stat_file`) and writes files
  (`lo_export`). With the `dblink` extension it opens another connection, and through it runs programs
  (`copy … to program`).
- The function name is hidden: `U&"pg\005Fread\005Ffile"`, or built while running
  (`query_to_xml('select pg_' || 'read_file(…)')`, `ts_stat`), also from a parameter.
- An account that is not a superuser but is a member of one, without inheriting, raises its role in the same
  query (`set_config('role', …)`).
- With an ordinary account, the server denies all of the above, also through a view. The
  only thing left open is `dblink`, if it is installed.

MySQL was closed by forbidding the name `LOAD_FILE` (ADR 0233). Here that criterion alone is not enough,
because the name can be hidden.

## Decision

Two layers. The first is the one that guarantees.

**1. In the connector: with an account that reaches the server no query runs**
(proposal: the coordinating thread decided it, not the team). It is `server-access.ts`. An account counts if, with
its role or with any it can assume (`SET`; before 16, any it is a member of):

- it is a superuser;
- it can use `pg_read_server_files`, `pg_write_server_files` or `pg_execute_server_program`;
- it can execute `pg_read_file`, `pg_read_binary_file`, `lo_import`, `lo_export`,
  `pg_file_write`, `pg_file_unlink` (the two of `adminpack`, up to 16) or `dblink_connect_u`,
  because someone gave it that permission.

It is asked in each transaction, in the same request that opens it, so a permission given with the
session open counts from the next query. It holds for executing and for estimating. The connection
test fails at the read step. If the answer is not a clear "no", it is rejected.

The administration and monitoring roles that do not reach the files do not count (`createrole`,
`createdb`, `pg_monitor`, `pg_read_all_data`, `pg_signal_backend`), nor does a role given without permission
to use or assume it. Such is the main account of a managed service (RDS, Cloud SQL),
which is not a superuser. It was tested with an account built the same, **not with a real service**. If
some service gave its administrator one of the permissions above, it would be rejected: nothing is lost,
a read-only account is used.

**2. In the analyzer: the read-only filter rejects the names** (`SERVER_ACCESS_NAMES`),
in the whole text and regardless of capitals: the functions that read or list files, `dblink`,
those that run a text as a query (`query_to_xml` and relatives, `ts_stat`, `ts_rewrite`) and the
names written with codes (`U&"…"`). It serves for what an ordinary account can indeed do: `dblink`
and, with `pg_monitor`, listing the log folders. It holds for every source, because they are names
that are not used for anything else. The cost is that a column or a text called exactly that way is
rejected.

## What the person sees

An error with **help**: in simple words, what happens, and the commands for creating a read-only
account in that database. It is seen on testing the connection (new or saved), in place of the general text
of the error, and on executing in the dataset editor. Whoever only looks at a page receives, as before,
that the account cannot read and to tell whoever administers.

For that `SourceError` gains an optional field, `help` (text in each language and commands to
copy). It is a change to the connector contract (ADR 0022), approved by the team on 27-Dec-2026. It is
only an addition: no connector has to change.

## What stops working

A connection saved with `postgres` or another superuser stops querying until the
account is changed. The catalog is still seen. Nothing saved is touched.

## What remains open

- **`dblink` with an ordinary account.** If the extension is installed, the server lets anyone
  use it. The filter rejects the name, and a function of another extension that runs a text
  (`crosstab`, `connectby`) can hide it. They are not rejected because they serve for cross tables.
  It is closed by removing the permission in the database.
- **What whoever administers created.** A `security definer` function of a superuser, or a
  foreign table over a file (`file_fdw`), deliver what their author put there to whoever has
  permission to use them. It is a permission given on purpose.
- **Other Postgres-compatible sources** that do not have `pg_has_role` would make the
  query fail. There is no such connector today.

## Changes from the review

- **A function of one's own with a name on the list rejected all accounts.** It was searched by
  name in any schema: an `lo_export` of the application in the `public` schema left the
  connection unable to query with any account. Now the database functions are looked at only in
  `pg_catalog`, and `dblink_connect_u` is recognized by its library.
- **With the permission over `adminpack`'s `pg_file_write` the account passed** and wrote files in
  the data folder, also inside `begin read only`. `pg_file_write` and
  `pg_file_unlink` are added. `pg_file_rename` is not added: `adminpack` leaves one of its forms open to
  everyone, and it would reject anyone.

## For the tasks that follow

- A new connector over an SQL engine: look at what an administrator account can do from a
  `select`, and if the name can be hidden, reject the account and not only the name.
- The tests that query through the connector do not use the account that administers the test
  server: `createReaderAccount` (`@mixto/connector-postgres/testing`).
- The walks ask for one more permission for their user (ADR 0071): giving `pg_read_server_files`.
