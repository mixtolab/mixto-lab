# 0233. MySQL and compatibles: the connector and what read only guarantees

Phase and task: F1b · 2

Date: 2026-12-26. Status: built and reviewed. F1b task 2 (N3). What is marked as
proposal was not asked for.

What was asked: a connector for MySQL and compatibles (MariaDB, Aurora and Cloud SQL with MySQL) that passes the
suite against a real MySQL and MariaDB, with parameters, cancellation and caps, and that rejects
a write. Without changing the connector contract (ADR 0022). The contract was enough.

## The driver

`mysql2` 3.27.0, MIT license, compatible with Apache 2.0. It brings eight packages, all MIT or Apache
2.0 and without install scripts. The official MariaDB driver was ruled out for being LGPL.

It is a single package (`@mixto/connector-mysql`) for the two families: they speak the same protocol and
share all the code.

## Two connection types: MySQL and MariaDB

**Proposal** (decided by the thread that coordinates the project on 2026-12-27; the team has not approved it).

The package puts two connectors, `mysql` and `mariadb`, each with its manifest. The servers do not
behave the same and what a connector declares holds for everything connected with it. The case that
asks for it: to summarize at the source a table that does not fit (ADR 0226) the rows have to be numbered in the
order of the query. MySQL 8.4 keeps it; MariaDB 11.4 ignores the `ORDER BY` of a subquery and
`ROW_NUMBER() OVER ()` numbers the rows according to their values. With a single connection type, separating them
later forced converting the ones already saved. MariaDB did not summarize; since
[ADR 0267](0267-mariadb-summarizes-at-the-source.md) it summarizes too.

- The connection test warns if the server is of the other type, and the connection does not open either: it
  can be saved without testing, and the server can change behind the same address.
- A server is assumed to be MariaDB when its `VERSION()` says so, and MySQL otherwise. If a
  compatible that is not MySQL and does not say so connects as MySQL, nothing is written or lost; what
  it may do differently is seen on testing it.
- A chart over a table that does not fit, in a connection type that does not know how to summarize it, says so with its
  text in `es` and `en` (`source_cannot_group` reaches the widget).

## Summarizing at the source (MySQL)

The team approved on 2026-12-27 adding `dialect.grouping.textRoundsFloats` to the contract: MySQL summarizes
huge tables, except `FLOAT` and `DOUBLE` columns. A `FLOAT` is written with six digits
(16777216 comes out as `16777200`) and the smallest or the largest come back with more digits than those the
connector delivers. Over those columns the source lists and groups, and says it cannot add, average, take
the smallest or the largest, or filter by value. The engine does not tell `FLOAT` from `DOUBLE`, so the
rule holds for both.

Text is compared with `utf8mb4_0900_bin`, which distinguishes capitals, accents and trailing spaces.

**The order.** MySQL does not number the rows of a subquery following its `order by`: with a join of
tables it loses it. It declares `grouping.losesQueryOrder` (a contract piece of data the team approved on
2026-12-27): if the dataset query asks for an order, its own or that of a query it carries inside,
nothing that depends on it is delivered from MySQL (the first rows, with or without an order asked by the
widget, the filtered rows and the groups without an order of their own) and the widget says it cannot. The
totals and the ordered groups continue. A query without `order by` promises no order and is answered.

The widget says it with its own text (`query_order_not_kept`) and without retry. The other causes
use the warning that there is too much data, without retry either.

It is assumed that the order is written in the query: if it comes from inside a view, it is not seen, and
those answers may bring other first rows or another order of groups than the whole table. It is not
recognized: reading the view definition asks for a permission the read account has no reason to
have. It is as a known limit in `packages/connector-mysql/README.md`. Forcing the order with
a hint (`NO_MERGE`) or a `limit` was ruled out: MySQL promises none.

It was tested in MySQL 8.4 with 300 random shapes (`query-pushdown-mysql.test.ts`) over a query without
order, one ordered by another column than the key and one with a join of tables. Without the rule, those of the
join give results different from the engine's.

Declaring `grouping` reaches three more things:

- **Row permission.** The first read is filtered in MySQL (ADR 0226). A policy over a
  `FLOAT` or `DOUBLE` column is not written there: the app filters it.
- **The engine that computes with the model (ADR 0237) does not compute in MySQL:** it asks for a copy, as before
  this change. It reads approximate numbers by their text, which here rounds, and part of its SQL
  (`VALUES` as a table) is not MySQL's. `textRoundsFloats` decides it.
- **Formulas (ADR 0228)** also ask that the connector declare how to write them, and MySQL does not
  do it. When it does, they have to deal with `FLOAT` and `DOUBLE`.

## Read only

Three layers, which do not depend on what the account can do:

1. **Only what starts as a read and delivers columns is executed.** The first word has
   to be `select`, `with`, `show`, `describe`, `desc`, `explain`, `values`, `table` or a
   parenthesis, and the server, on preparing the statement, has to say that it delivers columns. A
   comment that the server executes (`/*!`, `/*M!`) at the start rejects it.
2. **Each query runs in a read-only transaction**, which is rolled back on finishing.
3. **A single statement**, always prepared.

The first layer exists because the transaction is not enough: tested against MariaDB 11.4, inside it
`analyze table`, `check table`, `cache index` and `set statement tx_read_only=0 for optimize
table` run.

What remains true of any connector: the only real guarantee is an account that only reads.
A database function with `SQL SECURITY DEFINER` runs with the permissions of whoever created it; the
transaction prevents it from writing data, not from doing another thing its author put in it.

- **`LOAD_FILE` is always rejected.** It delivers the content of a server file to an account
  with the `FILE` privilege, and for the server that is reading: none of the three layers stops it
  (tested in MariaDB). Every text that contains `load_file` is rejected, also inside a text
  or a comment; a comment does not split a function name. A view or a database function
  created by someone who does have `FILE` is left outside this control.
- **In MySQL, `explain` is rejected:** on preparing it, it announces no columns. In MariaDB it does run.
- The connection test reads `SHOW GRANTS` to warn if the account can write. With a role
  that is not active, it says it is not known.

## The session settings

On opening a connection the global `sql_select_limit` the server may bring is removed, which
would trim the catalog and the permissions without warning. Before each query UTC, `utf8mb4`, the server mode without what changes how the
text is read (`ANSI_QUOTES`, `NO_BACKSLASH_ESCAPES` and the compound modes) and the deadlines are set. A query
could change the time zone while it runs:

- with the `SET_VAR` hint (MySQL), which restores the value on finishing: the query is rejected;
- with a database function: before delivering the last batch it is checked that the zone and the character
  set are still as they were set, and if not, the result ends in an error. The previous
  batches were already delivered, and the result is not left as good.

A function that changes the zone and restores it before finishing is not detected: for that someone has
to have created it in the database for that purpose.

## Deadline, cancellation and row cap

The connector counts the deadline with its clock; the server's is the backup if the process dies.
Cancelling, going over the deadline or closing the session closes the connection from another (`KILL CONNECTION`) and
the next request opens a new one. On reaching the row cap only the query is cut
(`KILL QUERY`) and the connection keeps being used.

Whoever cancelled or went over their deadline does not wait for the answer to that cut. The answer takes what
the server takes, up to the 5 s the connector waits for it: MariaDB 11.4 takes 2 s to answer the
`KILL` of a query that is in `SLEEP` when other sessions also use `SLEEP` (they share a
lock), although the cut connection receives its error instantly. The next request and the closing
of the session do wait for it: the session does not open another connection or count as closed with a cut
unanswered. The same if the cancellation arrives while the `KILL QUERY` of the row cap is being waited for:
the connection is abandoned, because that cut can still fall on what runs on it.

The other connection may fail to open (a cap of connections per user, a full server). At the
row cap what is left is then read and thrown away, within the request's deadline. On a deadline or
a cancellation the connection is abandoned and the query goes on in the server until it notices the cut
or meets its own deadline. If the cut request went out and it is not known whether it arrived, the connection is also
abandoned, so that it does not fall on the next query.

It is assumed that the number `CONNECTION_ID()` gives is the one `KILL` understands. With an intermediary
between the app and the server (a connection pooler) it may not be: there the cut fails, the
connection is abandoned and the query goes on in the server until its own deadline. No data is lost or
changed.

## Encryption

The driver checks the certificate against the address it connects to, which is the one the
network door checked, so with `verify-full` it would compare with `localhost`. The connector does the
check itself, against the name the person wrote and before sending the password,
hooked into the driver's encryption step (`connection.ts`). If another version stopped going
through there, the connection fails; and `mysql.tls.test.ts` tests it. That is why the driver version is
pinned.

- **Verify** (by default) uses the authorities Node trusts. Managed services
  that sign with an authority of their own ask to add it with `NODE_EXTRA_CA_CERTS`. If the name of the
  certificate is not that of the address used, "encrypt without verifying" is left.
- **Without encryption**, MySQL 8 forces asking it for its public key to send the password, and that key
  travels unverified. It is only allowed in that mode, and the field help warns of it.

## Types

- `TINYINT(1)` is an integer, not a boolean: it admits from -128 to 127. Boolean is `BIT(1)`.
- `TIME` is text: in MySQL it is a duration of up to 838 hours. The conformance suite does not test
  the `time` type in this connector.
- `TIMESTAMP` comes out as an instant in UTC and `DATETIME` as a time without a zone. A zero date comes out
  null.
- Parameters travel as text and the mark gives them the type. A number with more digits than
  the server keeps is rejected before: the server would trim it without warning.

Nothing of currency, units or formats: the connector delivers types and values, and how they are shown is
decided by whoever uses Mixto Lab.

Two things the server does differently from what is expected: `LIMIT {{n}}` with a parameter gives a
syntax error, because the mark goes inside a `CAST`; and comparing a `latin1` column with a text that
does not fit in that character set (an emoji) gives an error, not zero rows.

## What the engine reads differently from MySQL

The engine's analyzer assumes that every source that quotes names with backticks also has
texts between three quotes (`'''…'''`), which MySQL does not have. That is why a query **with
parameters** that writes a single-quote text as `''''` or `""""` is rejected
(`parameter_in_quotes`). Written `'\''` it works. It changes no result: it only rejects too much.

It is not fixed here: the dialect does not say whether there are three-quote texts, and for it to say so one has to
change the connector contract, which the team approves. **Proposal:** add it to the dialect.

## Variants and versions

Tested against MySQL 8.4 and MariaDB 11.4. **Aurora and Cloud SQL with MySQL were not tested**: they speak the
same protocol, and stay as "untested" until there is an account. The parameter marks
ask for MySQL 8.0.17 or later; on versions earlier than the tested ones nothing was checked and the
connector does not look at the version.

## What changes outside the folder

- The `mysql` and `mariadb` services join the tests that require a real service (ADR 0107):
  `TEST_MYSQL_URL` and `TEST_MARIADB_URL`, in CI, in the local check and in the gate. The
  gate requires them from a PR later than the connector's: the main copy of its tests
  hung if the list grew in the same PR. Since then those tests take the list from
  `servicios.mjs`. The gate does not yet look at what a test leaves in MySQL (ADR 0139); each
  test deletes its own.
- In CI, the gate, which is the main copy, is passed the list of services it
  knows. Without that, a PR that adds a service could not pass its own run.
- An image case can declare a server of its own (`servicio`, ADR 0087): the test
  brings it up on its network. Before there was only a Postgres and simulated sources.
- The function that `mixto.factory` names can create a list of connectors, and the package brings an
  image case for each one: `imagen/caso.mjs` and `imagen/caso-<id>.mjs`.
