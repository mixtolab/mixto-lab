# 0265. Calculations over large tables use the date index

Phase and task: F3 · 23

Date: 2026-12-27. Status: proposed. Task 23 of F3. Follows [ADR 0226](0226-large-tables-are-summarized-at-the-source.md)
(summarizing in the source) and [ADR 0237](0237-the-engine-that-computes-with-the-model.md) (model engine).

## Context

With five million rows, a question to the model took between 2 and 10 seconds, and the same calculation written by hand,
half a second. An index on the date did not help: the whole table was always read. The causes, measured one by one:

1. Each filter was written as `CASE WHEN ... THEN 1 ELSE 0 END = 1`. The source does not know how many rows that lets through:
   it expected 127 where there were 2.7 million, and sorted on disk what is put together in memory.
2. The date was compared wrapped in another expression, and that way no index serves.
3. Before cutting by month the table was walked to know between which days there is data, even if the question already said it.
4. Each column was read twice "as the connector delivers it", once in the source query and again on grouping. The
   source copies an expression into each place that names it, so a formula was computed three times per row.

## Decision

1. **A comparison is written as is in the `WHERE`**, where null is the same as false. Only inside a `not` is it
   turned into true or false before flipping it.
2. **A date is compared without wrapping it.** What the connector delivers empty (a date without end, or outside the years 0001
   to 9999) is left out with a second condition, which also uses the index. "After a day" is written as
   "from the next one", and not as "not up to that one".
3. **In the model, what is compared to the table's date goes next to the table**, not outside the joins. Of a snapshot,
   only by the date of the snapshot: by any other column, looking for repeated keys would look at fewer rows. A date
   already compared is read without looking at its limits again.
4. **The days come out of the question if it says them**, they are few stretches (up to 400) and are between the years 100 and 9899: at the
   edges of the calendar a period may start or end on a day that is not written. If not, the data is asked,
   as before, with a query that takes the first and the last from the index. Of a moment it is always asked,
   because one has to see a value to know whether it brings a zone.
5. **An already read column is named and nothing else** (`SourceColumnRef.clean`). The result of a formula per row stays behind
   a second barrier of the dialect, so that it is computed once and named everywhere.
6. **An approximate number is written and read back once, not three times.** Whether it is finite is looked at in the number.

It holds for everything that is summarized in the source, also the widgets without a model (points 1, 2 and 6). The connector
contract does not change, and a source that does not declare formulas notices nothing either.

## How long it takes

Local Postgres 16, 5,065,200 rows (579 MB) and 18 months of them (2.7 million), end to end:

| Question                                    | Before       | Now          |
| ------------------------------------------- | ------------ | ------------ |
| Sales by month                              | 5.1 s        | 1.2 to 1.3 s |
| Sales by day                                | 2.4 s        | 0.9 s        |
| Units by price, by month                    | 3.7 s        | 1.7 to 2.4 s |
| A formula with conditions, by month         | 5.2 s        | 2.0 s        |
| A division per row, by month                | 9.6 s        | 1.6 to 2.9 s |
| Text inside the formula, by month           | 7.0 s        | 2.8 to 4.3 s |
| Dates inside the formula, by month          | 9.9 s        | 3.3 s        |
| Running total by month                      | 3.3 s        | 1.0 to 1.2 s |
| Against the previous year, by month         | 7.1 s        | 2.8 to 3.7 s |
| A week by day, without an index on the date | 0.7 s        | 0.4 to 0.6 s |
| A week by day, with an index on the date    | 0.7 to 1.0 s | 0.02 s       |

The machine is shared: between one run and another there is up to a third of difference.

By hand, sales by month takes 0.5 s because Postgres spreads it among several processes. With a single one it takes about the
same as the engine now.

## What remains, and is not done here

**The connector reads with a cursor, and Postgres does not spread among processes what is read that way.** It is what is missing to get to
half a second. The cursor exists so that a large result is not loaded whole into memory and so as to cut in time.
A summary returns few rows and could go without it, but it has to be decided how one that did not turn out small is cut.
It is left proposed as a task of the connector.

## Assumptions, and what happens if they fail

- **A barrier does not change the result.** It is the one the connector's conformance suite already tests. If a source ignored it, the
  formula would be computed more times than needed, with the same figure. The first barrier, that of the permissions, was not touched.
- **Comparing dates never fails**, so doing it before looking at the permissions gives away no row. Only the
  dates are taken next to the table.
- **Sums of approximate numbers may change in the last digit**, because the source puts the rows together in another order
  (ADR 0226 already said so).
- **If the question says the days and new rows of another day arrive**, they do not count, the same as before. If it does not say them, the mark of
  "the data changed" stays as it was.

## Tests

- `query-pushdown.test.ts`: the filters give the same in the source as in the app, now also with empty dates, without end and
  from before year 1, and with 18 more filters.
- `model-engine.test.ts`, "large tables": the source plan searches by the index (for each level, with permissions, in another
  currency, comparing and with snapshots); a formula is computed exactly once per row; odd dates do not count in
  any range. It does not depend on how long anything takes.
