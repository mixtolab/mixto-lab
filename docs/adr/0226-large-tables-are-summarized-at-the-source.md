# 0226. Large tables are summarized at the source

Phase and task: F2 38

Date: 2026-12-26. Status: proposed. F2 task 38. The new piece of data of the connector contract was
approved by the team on 26-Dec-2026.

## Context

A widget over a dataset with more rows than the query cap (100,000) showed nothing: the
engine cuts the result and the shape engine refuses to add up a cut result, rightly.
Bringing all the rows is no way out: with millions they do not fit.

## Decision

1. **Only when it does not fit.** The dataset is queried as always. If the result arrives cut, the
   shapes that need all the rows are computed at the source. What fits does not change at all.
   (Changed by [ADR 0315](0315-a-saved-copy-calculates-the-shapes.md): a saved copy computes the shapes whether its rows fit or not.)
2. **The author's query is wrapped** (`packages/query/src/pushdown.ts`): its marks and values
   stay as they were, and outside it is filtered, grouped, ordered and cut. The only thing that can be
   removed from it is its final `order by`, and only when nothing looks at that order and removing it does not change which rows
   come out (with a `limit`, `offset`, `fetch`, `top`, `distinct on`, or a parameter or a parenthesis
   in the order, it is left: a function written there can multiply the rows).
3. **The shape engine still rules** (`source-shape.ts`). The source delivers one row per group;
   the order of text according to the workspace language, the ties, the decimals of an average, the
   calculated ones, the rest row and the limit come out of the engine, as with all the rows. For cutting
   at the source only keys it orders the same as the engine are used (numbers, dates, times,
   booleans); if a text one is left, all the tied ones come back and the engine decides.
4. **Permissions and filters before grouping.** The rows someone is not entitled to do not enter
   any count, a column that reaches them empty is not read and a hidden one cannot be named. The
   row policies hold also over a column that is empty or hidden for whoever asks. The
   names are quoted by the dialect and the values travel as parameters. The result is saved
   in the cache with the same permissions key as the rest, plus what was asked of the source.
5. **The connector contract adds an optional piece of data**, `dialect.grouping.exactText`: how a
   text is written to compare it letter by letter. Postgres and the app store declare it,
   so uploaded files and what is copied to the store are also summarized. BigQuery does not
   declare it yet because there is no way to test it here.
6. **What the source cannot do the same is rejected**, with the problem `truncated_input` and a
   cause in `details.cause`. A similar number is never delivered.

| Cause                   | When                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------- |
| `source_cannot_group`   | The source does not declare `grouping`                                              |
| `too_many_groups`       | There are more groups than the cap and the shape asks for no limit                  |
| `too_many_ties`         | The first ones tie in more groups than the cap                                      |
| `order_not_in_source`   | The cut would depend on ordering by text, which the source does differently         |
| `filter_not_in_source`  | Range over text, or date and time of which it is not known whether it is an instant |
| `measure_not_in_source` | Smallest or largest of text or boolean; calculations over JSON                      |
| `too_nested`            | More `SELECT`s one inside another than the source admits                            |
| `rest_not_in_source`    | Rest with keys of approximate decimals or binaries, or too many                     |

## The row permission, from the first read

For whoever has a row permission, the first read is also filtered at the source, whether or not there is something to
summarize: if not, all the rows travelled to the app to discard almost all.

- The access door keeps looking at each row that arrives (ADR 0032). The source filter only
  saves the trip: if it let one row too many through, the door takes it out anyway.
- What cannot happen is that it leave out one the door would admit. That is why it is written the same as
  on grouping (text letter by letter, number by its value), and first the columns are asked for without
  rows: if a column of the policy is missing, is repeated or is of another type, it is not filtered at the
  source and the door explains it as always.
- A number of the policy is compared read by its text, as in the door: an `oid` arrives as a
  number and the source does not know how to subtract it or compare it with one.
- A null is recognized with `num_nulls`, not with `is null`: `is null` gives true also for a composite
  type with all its fields empty, which the connector delivers as the text `(,)`.
- The author's query goes whole, with its `order by`. Not every query can go inside another (a
  `show`, or two columns with the same name in MySQL): if on asking for the columns the source says
  it does not understand it, it is read as it is and the door filters each row, as before this filter.
- The estimate and the warning of a large read (ADR 0090) are done on the unfiltered query,
  as before; only afterwards does the filtered query go.
- It is not done in a source that launches jobs or in one that does not declare `grouping`.

## What is assumed, and what happens if it fails

- The source numbers the rows of the subquery in the order of the query. Postgres does it. MySQL
  not always, and that is why it declares `losesQueryOrder` (ADR 0233): if the query asks for an order, nothing
  that depends on it is given. A source that did not follow it and did not declare it would deliver other first
  rows, or another order of the groups.
- A shape may need more than one query (groups, rest, totals of a part). If the table
  changes between them, the rest or the part may not square with the first ones because of what came in during
  that instant. Nothing is saved wrong and the next refresh corrects it. Doing them over one
  same snapshot of the database would ask for another change of the connector contract.
- Sums and averages of approximate decimals (`float`) may differ in the last digit,
  because the source adds in another order. On cutting by one of those figures, two groups that differ
  only there may end up in another order, or one may get in instead of the other at the edge of the limit. The same
  with averages of enormous integers, of which Postgres keeps fewer decimals than the engine.
- The source rounds the averages (MySQL, to four decimals more than the column). Rounding joins
  distinct values but does not invert them: on cutting by an average ties are not broken there, all
  the tied ones come out and the engine decides. If they are more than the cap, the widget says it cannot.
- A `numeric` key without a fixed scale may show the same number with another amount of zeros.
- On filtering by permission, the source respects the order of the subquery. Postgres and MySQL do it.
  MariaDB does not, and declares `filteringLosesOrder` ([ADR 0267](0267-mariadb-summarizes-at-the-source.md)): if the
  query asks for an order, the app filters. One that did not declare it would show the rows in another order.

## What it does not do yet

- In a source that does not declare `grouping`, for whoever has a row permission all the rows still
  reach the app to be filtered there.
- In a database that does not store in UTF-8, a value of an attribute with a letter the database cannot
  write makes the filtered query fail (before it just did not match). It shows nothing extra.
- With a slow source, each shape times out separately and they go in a queue: several widgets of the
  same dataset add up their waits.

## How long it takes

[ADR 0265](0265-large-tables-use-the-date-index.md) changed how filters are written so that the
source uses its indexes. What is below is from before.

Local Postgres with 4 cores, 4.1 million rows, author's query with its `order by`:

| Shape                                     | End to end   |
| ----------------------------------------- | ------------ |
| 12 ordered groups                         | 3.6 s        |
| 12 groups without a requested order       | 6.0 s        |
| The first 10 of 50,000, with the rest row | 6.4 s        |
| First 5 to 50 by two keys, with the rest  | 4.3 to 4.7 s |

It includes the first read up to the cap, which the dataset cache shares. Removing the author's
`order by` when nobody looks at it lowers the grouped query from 3.1 s to 0.6 s with the same result.
Without a requested order in the shape it is kept, because it decides in which order the groups come out.

## Alternatives

- **Bringing everything in parts and adding up in the app.** Ruled out: with millions of rows it takes long and occupies what
  there is not.
- **Ordering and breaking ties for everything at the source.** Ruled out: text is ordered differently and the numbers
  on screen would depend on the source.
- **Having the author write the query already grouped.** It is still possible, but it forces one dataset
  per widget.
