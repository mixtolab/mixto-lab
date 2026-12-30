# 0253. SQL Server: read only by permissions, and the driver with a patch

Phase and task: F1b · 3

Date: 2026-12-27. Task 3 of F1b. Status: **proposed**. That the connector only
work with accounts that cannot write was decided by the coordination on 27-Dec; the team has not
approved it.

## What is asked

A connector for SQL Server and compatibles that passes the suite against a real server, and that says
clearly what read only guarantees.

## Decisions

1. **The guarantee is the account's permissions.** SQL Server has no read-only session or
   transaction (its standard compliance notes say it is done with permissions). That is why
   the connector does not declare `read_only_session`, and **with an account that can write no
   query runs** (proposal): it fails on opening, with the commands for creating an account that only
   reads. The connection test still passes with it and warns that it can write, as the
   suite asks. It is changed by removing one line of `session.ts`.
2. **What counts as being able to write.** Every permission that is not clearly a read one, on the
   server and in each database the account gets into, also `master`, `msdb`, `model` and `tempdb`
   (from a procedure in `msdb` one could write in the database of the connection): writing or altering a
   table, view or column, asking a sequence for numbers, taking from a queue, executing a
   procedure (it can write what the account cannot), reading files of the server, impersonating
   another account, altering a role or taking a schema. Executing a T-SQL function does not count, because
   it cannot change anything stored; nor does what the server gives everyone (`public`) over what it
   brings itself. **Owning something also counts**, because it can be dropped or changed without it being
   noted as a permission: a table, view, function or synonym; a type, a certificate, a key,
   something of messaging or search; a role, an endpoint, a database or a schema, even if
   empty. The exception is a schema among those that come with the database (those of the fixed roles and
   `guest`) as long as it has nothing: it cannot be dropped and it is easy to mark it without meaning to. It was tested that
   an account that owns a schema whose tables have another owner wrote in them.
   Also the database credential and the event notifications (of the database and of the server) that the
   account created when it could do more: the third review found them. **A test compares the lists
   of the connector (`owned.ts`) with the server's views that record an owner**; those left out
   go there with their reason, so a new version of the server makes it fail instead of letting
   an account through. **It is assumed** that the owner is recorded in a `principal_id` column or with `owner` in the
   name. External assemblies, libraries and languages, full-text catalogs and availability
   groups are asked about but were not tested (the test server does not let them be built); the
   endpoint was tested by hand, because only one of that class fits per server.
   **An account that is hidden something of this is not used either**
   ([ADR 0285](0285-the-sql-server-account-must-see-its-permissions.md)).
   **The warning says what was found, where and how it is fixed.** What belongs to the account is moved to another
   owner with the commands it brings (each one tested: afterwards the account gets in); what does not admit
   changing owner, or a write permission, asks for a new account. Accounts made with
   `sp_adduser` or `sp_grantdbaccess` are left owning an empty schema and the warning names it.
3. **Nets that do not depend on the account.** The dialect declares `statementSeparator: optional` (two
   statements do not need a semicolon), each query runs in a transaction that is rolled back, and
   the connector rejects `openquery`, `openrowset`, `opendatasource` and the functions that read log
   files: they open another connection or read the server from a `select`.
4. **The driver is `tedious` 20.6.0 (MIT) with a patch** (`patches/`). It delivers `decimal`,
   `numeric`, `money` and `smallmoney` as a machine number, which keeps some 15 digits: a large
   amount would arrive changed, without warning. The patch delivers them as exact text. If the
   version changes, `pnpm install` fails because of the unused patch, and `tds.test.ts` fails if it is not
   applied; besides, the connector rejects an exact number that arrives as a number.
5. **The network.** The connector does not open sockets: the driver is given how to get there, and each server it
   wants to get into (also if a service redirects it) goes through `context.network.endpoint`.
6. **It does not summarize in the database yet** (`grouping`): it goes in a separate task, as in MySQL.
7. **The examination of the account does not walk the objects of the database.** It reads the granted permissions and the
   roles, and asks for the owners in the catalog, in separate statements (together, the server
   walked everything). Measured on 28-Dec against SQL Server 2022, a full examination of an account that only
   reads, with tables of one column: before 0.12 s with 1 table, 0.28 s with 4,000, 0.66 s with 12,000 and
   1.5 s with 36,000, on each query; now between 0.06 and 0.08 s in the four, and opening the session
   about 0.09 s. What grew were two questions: the owner one and that of the granted permissions, which
   joined with the objects. Only an account in a fixed role that writes walks object by object. The
   result is not kept: a permission given afterwards is seen on the next query. **The catalog does
   grow:** about 8 s with 12,000 tables of 50 columns ([ADR 0279](0279-the-sql-server-catalog-asks-per-table.md)).
8. **Linked servers: it is not queried, unless whoever administers the connection allows it**
   (decided by Claude on 27-Dec, with the coordination). A link can take the account, with another
   password, to write on another server, and the account does not see the link by default, so there is no way to
   know it. If the server has some link with access to data or to procedures, the option
   "Usar aunque el servidor tenga enlaces a otros servidores", off at the start, decides. Whoever can already
   administer the connection (`connection.manage`) changes it. A server with replication counts as
   linked.
9. **A passing error does not make the opening fail.** While someone creates or deletes accounts and databases,
   the server may choose the examination as the victim of a deadlock (1205). Since the examination and the
   catalog only read, they are repeated until they answer or the deadline is met.
10. **The language, the first day of the week and the date order are those of the account.** The
    driver fixed English, Sunday and month-day-year.
11. **The deadline and cancelling cut at once**, even if whoever reads does not ask for more rows. The server also counts
    the deadline when the query waits for a lock; whichever gives the time first, it comes out as an expired deadline.

## The driver patch

- **File:** `patches/tedious@20.6.0.patch`, declared in `pnpm-workspace.yaml`. It holds only for
  `tedious` **20.6.0**, pinned that way in the `package.json` of `source-kit`.
- **Where it lives:** `tedious` is declared only by `@mixto/source-kit`, which delivers it through
  `@mixto/source-kit/tds`, and the connector asks for it there (**proposal**). The patch holds for the whole
  repository: if only the connector asked for the library, deleting its folder would leave it unused and
  `pnpm install` would fail (ADR 0095). `allowUnusedPatches` was ruled out: it would let the security
  patches of other libraries fall silently (ADR 0218). The patch test is in
  `packages/source-kit/src/tds.test.ts`.
- **What it changes:** one file, `lib/value-parser.js`: the three functions that read `decimal`,
  `numeric`, `money` and `smallmoney` build the exact text from the bytes, with unlimited integers.
  The same holds inside a `sql_variant`.
- **When it can be removed:** when a version of `tedious` delivers those four types as exact
  text, by default or with an option. There is none today (it is asked for in their repository, issues 163 and
  1675). On raising the version: remove the patch and run `tds.test.ts`; if it passes, it goes; if not, it is
  redone for the new version.
- **If it is forgotten:** `pnpm install` fails because the patch is left unused, and if not,
  `tds.test.ts` fails. When running, the connector rejects an exact number that does not arrive as text.

## Dependencies (review S4)

`tedious` 20.6.0 is MIT and brings 69 packages (about 65 MB), with MIT, BSD-3-Clause,
Apache-2.0, ISC and 0BSD licenses. Most are from the sign-in with a cloud directory (`@azure/identity`),
which the connector does not use. The audit was left without high warnings.

## What is assumed, and what happens if it fails

- **The permission check sees everything that writes.** If a way of writing escapes it, there remain the
  read-only filter of the engine and the transaction that is rolled back (which a `COMMIT` inside the
  query leaves without effect). Our own tests cover the ways above; they do not cover a function
  or an assembly made in .NET with access to the outside, nor permissions inherited from a Windows
  group, nor a permission someone has given everyone (`public`) on a procedure of the server
  itself (those cannot be told apart from the ones it brings).
- **With the links option on**, whoever turned it on answers for no link letting one
  write: the connector cannot check it.
- **The patch fits the pinned version of the driver.** If not, the build fails: it does not deliver
  changed numbers.

## Tested against a server

SQL Server 2022 (16.0.4335.5, developer edition), image
`mcr.microsoft.com/mssql/server:2022-CU28-GDR1-ubuntu-22.04`. The team accepted its license for testing
on 27-Dec. The conformance suite, our own tests, the encryption and the product image.

The suite database uses a UTF-8 collation: in one with a code page, a text written in
the query without `N` loses the letters that do not fit, which is how the server reads and not how one escapes.
Parameters arrive whole in any database, and our own tests check it.

The cold review of 27-Dec found points 7 to 11 and the part about the system databases and the
server roles of point 2; each one has its test.

## Not tested

- Managed cloud services, and the image on a Mac with an Apple chip (it runs emulated).

## Known limits

- A text compared with a `varchar` column is sent as `nvarchar`: the server converts the
  column and may not use its index.
- An account that sees the tables but cannot read any, and a database without tables, give the same error
  in the test: the server does not show what the account cannot touch.
- The numbers of a parameter fit in `decimal(38,18)`: with more digits or decimals it is rejected.
