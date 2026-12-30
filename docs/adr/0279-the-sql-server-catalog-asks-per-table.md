# 0279. The SQL Server catalog asks per table

Phase and task: F1b · 3

Date: 2026-12-28. Status: proposed, not reviewed. F1b task 3, pending items. Changes
point 7 of [ADR 0253](0253-sql-server-read-only-and-decimals.md).

## Context

Listing a database of 12,000 tables of 50 columns took about 28 s, and the app cuts off at 60. The
connector asked the server, for each one of the 600,000 columns, whether the account can read it, and
that is expensive.

## Decision

1. **The question is asked per table.** The server answers that an account can read a table only if it can
   read all its columns: with one denied, to it, to one of its roles or to everyone, it says no. If it says
   yes, its columns go without asking about any.
2. **Column by column, only in the others that have some column permission recorded.** Without one, a
   table that is not read whole is not read anywhere. That way the columns of each table
   that the account sees and cannot read are not walked. An account that was denied seeing its permissions cannot see
   which ones they are: for that one all are asked about, as before.
3. **The columns are requested in batches of 1,000 tables**, and not with all the numbers in a single query.

The same rule applies to the "it can read something" step of the connection test.

## How long it takes

SQL Server 2022 in a container, 12,000 tables of 50 columns, two consecutive reads:

| Account                                           | Before            | Now             |
| ------------------------------------------------- | ----------------- | --------------- |
| Reads everything (12,000 tables, 600,000 columns) | 28.2 s and 26.3 s | 8.1 s and 7.3 s |
| Sees the 12,000 tables and can only read three    | 10.7 s            | 0.4 s           |

The last row holds if the database has few column permissions. The cost grows with however many there are, **even if they belong to
other accounts**: with 1,500, from 1.3 to 2.2 s; with 13,500, from 6 to 8 s. Before, in that same case, it was 11 to 13 s.

"Before", in the second row, is only the query that chooses the tables. Of the 8 s that remain, 5 are taken by the
server in delivering its own list of columns, without asking anything: it checks on its own each row of
`sys.columns`. That cannot be avoided when reading all the columns.

## What is assumed, and what happens if it fails

- **A table that is read whole has no denied columns.** A test checks it by comparing the
  catalog with what the server answers column by column, in twelve mixes of granted and denied permissions.
  If another version answered differently, the catalog would name a column that the account cannot read: the
  server would reject the query that asks for it. No data is shown.
- **An account sees the permissions that apply to it**, its own and those of its roles, also of a role inside
  another, **or it shows that it does not see them**: whoever administers can deny it, and then its own
  record, or that of its role, is missing too. It was measured on SQL Server 2019 and 2022. If one hid without it showing, the list would be missing
  the table that is only read through that column permission.
- With thousands of tables that are only read in part, each column of those is still asked about.

## The warning of an account that writes

Two sentences did not fit the case. Now the warning says that a permission remains to be removed when that is
what is missing, and only speaks of changing the owner if something does not admit it. Of a schema among those that come with
the database it says that it counts because it has something inside, and does not name `sp_adduser`.

## Alternatives

- **Reading the catalog in parts over several connections.** Ruled out: it loads the customer's server more to
  lower a time that already fits within the deadline.
- **Storing the table numbers in a temporary table.** Ruled out: it is writing, even if it is in the
  temporary database.
