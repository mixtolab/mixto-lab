# 0288. SQL Server summarizes in the source

Phase and task: F1b · 3

Date: 2026-12-28. Status: the contract fields and the second read are approved; how the fields are used is proposed. Follows
[ADR 0226](0226-large-tables-are-summarized-at-the-source.md) (the source filters, groups, sorts and
cuts) and [ADR 0253](0253-sql-server-read-only-and-decimals.md) (the connector).

## Context

Over a result that does not fit in the row limit, a widget asks the source for the summary. SQL Server
could not do it: a large table could only be charted by writing the grouping by hand in the query. It
does several things differently from Postgres, MySQL and MariaDB, all of them measured on the server:

1. **It does not accept every query inside another one**: no `with`, no `option (…)`, and no `order by`
   that does not cut rows.
2. **When comparing, it ignores trailing spaces** in a text and trailing zeros in bytes, under any
   collation. "North" and "North " fall in one group, and a row-level permission on one would show the
   other.
3. **It adds in the column's type**: the sum of an `int` column fails above two billion. `COUNT` is an
   `int` too.
4. **A `datetime` stores thirds of a hundredth of a second**: it delivers `.003` and compares as
   `.0033333`.
5. `ROW_NUMBER()` requires an order.
6. It does not store `NaN`, infinities or dates outside the years 0001 to 9999, so there is nothing of
   that kind to clean.

## Decision

Each difference is an optional field of `dialect.grouping`. A connector that declares none writes the
same SQL as before.

| Field                            | What the engine does                                                                                      |
| -------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `plainSubqueries`                | Moves the `with` up and the `option (…)` down, and removes the order or adds `offset 0 rows` to it        |
| `distinctText`, `distinctBinary` | Compares and counts distinct values by an expression that does tell them apart, and also groups by it     |
| `integerTotals`, `countFunction` | Adds integers in a type where they fit, and counts with `COUNT_BIG`                                       |
| `roundsClock`                    | Does not filter in the source by a time with a fraction of a second: it says it cannot                    |
| `rowNumberOrder`                 | What goes in the `order by` of `ROW_NUMBER()` when none is asked for                                      |
| `plainValues`                    | Reads the columns as they are, without checking for finite numbers or dates in range, so indexes are used |

SQL Server also declares what already existed: it does not add or filter approximate numbers in the
source (`textRoundsFloats`), and an answer that depends on the query's order is not given there
(`losesQueryOrder`, `filteringLosesOrder`), because the server does not promise to keep it.

The `distinctText` expression puts a period after the text: with something behind them, the spaces are
no longer trailing. **The same does not work for bytes.** With `x + 0x01`, if the server groups by
sorting, it takes as sorted what it sorted by `x` alone, and for it `0x` and `0x00` are equal: they come
out mixed and it splits the groups. With 3,000 rows it delivered 3,000 groups instead of 3. Bytes are
compared written in hexadecimal.

One change reaches every source, and it is **decided** (approved on 2026-12-28): if the first read, with the row-level
permission written in the source, comes back as a badly written query, the app reads the author's query
whole and filters it itself, with the same permissions, checking each row as always. It covers a column whose type the source does
not know how to compare that way. Nobody receives extra rows; the cost is a second read. Any other
failure is reported, without reading again.

## Measured

A table of 5 million rows with 200 zones, on a 4-core server busy with other tests. The first ten groups
with the row for the rest, from request to answer:

| What is asked                                       | Time         |
| --------------------------------------------------- | ------------ |
| A total                                             | 0.5 to 0.7 s |
| Sum by zone                                         | 6 to 9 s     |
| Sum by zone and day                                 | 10 to 11 s   |
| Margin by zone, with a formula                      | 7 to 9 s     |
| Sum by zone with an `IF` on each row                | 9 to 11 s    |
| Only the sum by zone, written by hand, with no rest | 0.2 to 0.5 s |

**Grouping by a text is the expensive part**: comparing it letter by letter without losing any forces the
server to read it as a text of unlimited length. A text of fixed length would be about five times faster,
but it would silently cut a `varchar` column of more than 4,000 letters, and merge different texts.

The row for the rest used to leave out the groups already counted with a list (`not in`), and the server
read the text again for each value: 11 seconds with ten groups. With a `left join` it is 2. It is used
when the source declares `distinctText`; the others keep the list.

## What is assumed, and what happens if it is wrong

- **That with something behind them two different texts are never equal**, nor two different byte strings
  in hexadecimal. If this failed, groups would merge, and a row-level permission on one would show the
  other. A test covers both ways the server groups (by sorting and with a hash table).
- **That `with` and `option (…)` are recognized by being outside every parenthesis, comment and text.** If
  an unusual query is not recognized, the server rejects it and the message says it cannot be summarized
  in the source.
- **That nothing the connector delivers comes out null for being out of range** (`plainValues`): SQL Server
  does not store such values.

## What is missing

- A row-level permission or a filter with a **long list of texts** is still written as a list, and costs
  more than a second per value on those 5 million rows. With a long list it reaches the time limit and
  says so; it never gives a wrong figure.
- The sum of a division on each row (`SUM([a] * [b] / 100)`) is an approximate number, and those are not
  added in the source.
