# 0285. The SQL Server account must see its permissions to be used

Phase and task: F1b · 3

Date: 2026-12-28. Status: accepted by the team on 28-Dec-2026. F1b task 3, pending items. Completes
point 2 of [ADR 0253](0253-sql-server-read-only-and-decimals.md).

## Context

With an account that can write no query runs. To know it, the connector reads the permissions and
the owners in the server's catalog. But whoever administers can deny an account seeing that, and
then the server answers as if there were nothing. The examination found nothing and passed as good an
account that wrote.

## Decision

**If it cannot be checked that the account only reads, it is not queried with.** Besides asking
about what it writes, the examination asks whether it gets to see everything. It does not see it in three cases:

1. **It does not see its own record, or that of one of its roles**, in the database or on the server. The identities of the
   session (`sys.user_token`, `sys.login_token`) are always visible; when seeing permissions is denied, the record
   disappears with them.
2. **It was denied seeing a thing** (`VIEW DEFINITION` or `CONTROL` on a schema, a table, a type, a
   role). That denial is visible; the thing is not, so one does not know whether it is its own.
3. **It does not see the other databases of the server** (it lacks `VIEW ANY DATABASE`). It can get into one and write in
   it without it showing in the list.

If in what it does see there is already something that writes, the warning says that. If not, it says what it cannot see and how it is
fixed.

**It is said in the three places where it shows**, with the same commands:

- On querying, and on reading the list of tables. That screen only showed a general message; now it shows
  whatever the connector says, whatever it is, because only whoever administers the connection sees it.
- In the connection test: the write check is skipped and says why, as the spreadsheets already do
  (ADR 0095). If the account is not allowed to see any table, it says so in the read step, instead of "it cannot
  read any".

## What was measured

SQL Server 2019 (latest image) and 2022 (CU28), with made-up data. Thirteen ways of writing were crossed
with the ways of denying, and in each one the same account tried to write:

| Version | Combinations that could be built | Wrote and were accepted, before | Now |
| ------- | -------------------------------- | ------------------------------- | --- |
| 2019    | 238                              | 32                              | 0   |
| 2022    | 266                              | 46                              | 0   |

On a database of 4,000 tables, the examination still takes less than 0.1 s.

## Which accounts stop being accepted

Some only read, but there is no way to check it:

- Those denied seeing definitions or seeing security. With the first the catalog already came out empty for them.
- Those of a server where seeing the other databases was removed from everyone. The warning brings the command that fixes it
  (`grant view any database`), which gives access to no database.
- Those that live only inside a database, with no login on the server. They do not see the other databases and cannot be
  given permission, and it was measured that they get into one open to guests and write there. An account with a
  login on the server has to be used. Nothing changes in the managed single-database service, which has no
  server permissions.

**What whoever already had that connection in use sees.** The connection stays saved, unchanged, and the list of tables
already read is still there. Each new query fails: on a page, the widget says that the connection's account cannot
read that data and to ask whoever administers it. Whoever administers it sees the full warning in the
dataset editor, on reading the list of tables again and in the connection test.

**How it is fixed.** Remove the denial, give the command of the warning or put in the connection a new account that
only reads. The next query already works: the examination is made every time a session is opened and is not stored.

## What is assumed, and what happens if it fails

- **When the server hides someone's permissions, it also hides their record.** It held in all the
  combinations, on both versions. If a new version hid only the permissions, an account that
  writes would pass again; the tests against the server would show it on changing image. The
  other nets of ADR 0253 remain: the read-only filter and the transaction that is rolled back.

## Alternatives

- **Asking permission by permission with the server's functions**, which answer even if the rows cannot be
  seen. Ruled out: each thing has to be named, and things are hidden too.
- **Warning and querying anyway.** Ruled out: it is passing an account as good without knowing.
