# 0267. MariaDB summarizes large tables in the source

Phase and task: F3 · 23

Date: 2026-12-27. Status: the contract was approved by the team on 27-Dec-2026. Task 23 of F3. Follows
[ADR 0226](0226-large-tables-are-summarized-at-the-source.md) (summarizing in the source) and
[ADR 0233](0233-mysql-and-compatible-databases.md) (the MySQL and MariaDB connector).

## Context

A chart over a MariaDB table that does not fit in the application only said that it could not. The reason was that
MariaDB ignores the `order by` of a query that goes inside another, and summarizing numbers the rows in that order. Later,
for MySQL, `losesQueryOrder` was added to the contract: if the query asks for an order, what depends on it is not
delivered and the widget says so. With that MariaDB can summarize too. It is also needed for it to compute formulas.

## Decision

1. **MariaDB declares `grouping`**, like MySQL: text letter by letter (with `utf8mb4_nopad_bin`, which
   distinguishes capitals, accents and trailing spaces), `textRoundsFloats` and `losesQueryOrder`.
2. **A new optional field in the contract, `grouping.filteringLosesOrder`.** MariaDB loses the order even if from
   outside one only filters, and that is how row permissions are applied on the first read. With this field, if the
   query asks for an order, the application applies those permissions on receiving the rows, as before in MariaDB. MySQL does not
   declare it: [its documentation](https://dev.mysql.com/doc/refman/8.4/en/derived-table-optimization.html) says that it passes
   the order outward in that case. No other connector changes.
3. **The rest row leaves out the groups already counted with a `left join`, not with a `not exists`**, in all the
   sources. With `not exists`, MariaDB gave another figure.

4. **How many `SELECT`s the database admits one inside another is measured on the finished query.**
   [ADR 0266](0266-formulas-in-mysql.md) set aside a fixed 13 for what goes around a formula: it was an
   assumption written in the code. Now the whole text is counted (what the author wrote, the formulas and the layers
   of summarizing) against what the connector declares, and if it does not fit it is rejected with the cause `too_nested`. It holds for every
   source that declares it. MariaDB declares `nestedSelects: 63`, the same as MySQL: tested on both servers.

None of these rules asks which database it is: the engine only reads what the connector declares.

## What MariaDB did wrong

MariaDB remembers what a subquery answered for each value of the outer column, and looks up that value with the
order of the column, not with the one the comparison asks for. In a column that does not distinguish capitals, "ab" received the
answer of "AB": the rest row added up groups that were already counted. Tested in MariaDB 11.4.14; with
`subquery_cache=off` the figure comes out right.

That setting is not turned off in the session: it would also change how the author's query runs. The subquery is taken out, which
fixes the cause and besides costs the same or less. A million rows, with two keys:

| Source       | 20 groups, before and now | 500 groups, before and now |
| ------------ | ------------------------- | -------------------------- |
| Postgres 17  | 0.23 s and 0.25 s         | 0.28 s and 0.24 s          |
| MySQL 8.4    | 0.37 s and 0.44 s         | 1.04 s and 0.34 s          |
| MariaDB 11.4 | 0.53 s and 0.39 s         | 3.30 s and 0.45 s          |

**Rule for what comes:** in MariaDB, a subquery that looks at an outer text column can give another
figure. The templates of its formulas cannot carry any that looks at the raw column
([ADR 0270](0270-formulas-in-mariadb.md)).

## What is assumed, and what happens if it fails

- The order is written in the query. If it comes from inside a view it is not seen, and other first rows come out (the same
  as in MySQL, ADR 0233).
- What a `with` names is counted where it is written, not where it is used, and what is inside a view is not seen. If because of
  that the database counts more levels, it rejects it itself, with its error. It does not give another figure.
- Without a requested order, any is valid. MariaDB then numbers the rows according to their values: the groups are the same,
  but with a limit and without order the first ones may be others than with a small table.
- MariaDB 10.2 or newer, which is where the window functions and that way of comparing are. On an older one the
  query fails and the widget gives the error of the source. It was tested on 11.4.

## What it does not do yet

- With row permissions and an `order by` in the query, the rows still all travel to the application. Nothing is lost
  or shown beyond what should be, but with a large table it can go past the deadline. It is avoided by removing the `order by` from the query and ordering in the
  chart.
- Formulas, which go in [ADR 0270](0270-formulas-in-mariadb.md).
- The data model engine still asks for a copy in MySQL and in MariaDB (ADR 0233).

## How it was checked

- 3,300 random shapes in MariaDB 11.4, over a query without order, an ordered one and one that joins tables: the same as the
  engine with all the rows, or it says it cannot. The table uses the way of comparing that MariaDB brings from the factory, which
  does not distinguish capitals; with one that does, the failure of the rest was not visible.
- The same tests still pass in MySQL and in Postgres.
- Without `filteringLosesOrder`, the permissions test over an ordered query fails.

## Alternatives

- **Forcing the order with an enormous `limit` inside the subquery.** Ruled out: today it works, but MariaDB does not promise it.
- **Not filtering in the source in any database that declares `losesQueryOrder`.** Ruled out: in MySQL it would bring back all
  the rows to the application without need.
