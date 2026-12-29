# SQL Server connector

Reads tables and views from SQL Server and compatible databases. The decisions are in [ADR
0253](../../docs/adr/0253-sql-server-solo-lectura-y-decimales.md).

## The account has to be read-only

SQL Server has no read-only session. With an account that can write, no query runs. Being able to
impersonate another account, alter a role, take over a schema or own something (a table, a function,
a type, a certificate, a schema even if it is empty) also counts as being able to write, in any
database, including the system ones. An account that works (with a password of your own: the server
rejects the example one):

```sql
create login mixto_reader with password = '<new-password>';
use [my_database];
create user mixto_reader for login mixto_reader;
alter role db_datareader add member mixto_reader;
```

## Linked servers

If the server has links to other servers, it is not queried: a link can take the account, under
another credential, to write over there, and the account cannot see all of them. Whoever manages the
connection can turn on "Use even if the server has links to other servers" if they know that none of
them allows writing.

## Testing

Against a real SQL Server, with an account that can create databases and logins:

```sh
TEST_SQLSERVER_URL=sqlserver://sa:password@localhost:1433 pnpm --filter @mixto/connector-sqlserver test
```

One test creates a linked server while it runs and deletes it when it finishes.

Starting the `mcr.microsoft.com/mssql/server` image requires accepting Microsoft's license
(`ACCEPT_EULA=Y`). The Developer edition is free and is only for testing and development.

## Limits

- It does not yet summarize in the database a table that does not fit.
- A string written in the query without `N` (`'…'`) is read by the server with the database's code
  page: letters that do not fit are lost. With `N'…'` they arrive intact.
- A named instance is reached through its port.
- The language, first day of the week and date order of a query are the ones the account has on the
  server.
- It does not sign in with Windows or cloud directory accounts: only a SQL Server user and password.
