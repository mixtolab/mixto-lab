# 0332. A widget over a dataset groups a date by a level

- State: proposed
- Date: 2026-12-30
- Changes: the page document of 0151, which goes to version 6; how the periods of 0237 are written for a source.

## Context

A widget over a model groups a date by day, week, month, quarter or year. A widget over a dataset groups by whole
columns only, so a column with a date and time gives one point per instant. The settings panel of the line chart found
the gap: with a model it offers "Group by", and with a dataset it cannot.

The model already says what a level is (`packages/query/src/model/time.ts`): the first day of the period, with the
model's zone, first day of the week and first month of the year; the engine computes the edges and writes them to the
source as comparisons of dates, so no source needs to know about weeks or zones.

## Options

To write the level:

1. **The entry of `groupBy` can carry it:** `{ "field": "sold_at", "level": "month" }`.
2. **A map beside it,** `levels: { "sold_at": "month" }`. Two places to keep in step.
3. **A `by` like that of a model.** A second way to say `groupBy`.

To compare with the previous period:

1. **Move the first day of each period with the rule** and pair the periods. Months against "the previous 45 days" meet
   nothing, and a week against a year ago starts on another day.
2. **Move each date with the rule and then group,** as a model does (0255).

## Decision

Option 1 and option 2.

### How it is written

```json
"groupBy": ["store", { "field": "sold_at", "level": "month" }]
```

- The levels are `day`, `week`, `month`, `quarter` and `year`. There is no `hour`: a model does not cut by hour either.
- The column of the result keeps the name of the field, so `slots` and `sort` do not change. Its type is `date` and its
  value the first day of the period. The label of the column travels with it; its format and decimals do not, because a
  period is no longer the column.
- A text entry means what it meant. Page version 6 adds the object, and versions 1 to 5 open as they are.

### Which calendar

- The zone and the first day of the week are those of the workspace, the same the filters and comparisons of that widget
  already use. The year starts in January: the workspace declares no other first month, and `this_year` already counts
  from January. A business year that starts in another month is declared in a model.
- An instant (`…Z`) falls on the day the clock of that zone shows. A date, and a time without zone, on the day written.
- The period of a day is `periodStart`, the function of the model. There is no second calendar.

### Where it is computed

| Where the rows are                                                                    | Who groups                                       |
| ------------------------------------------------------------------------------------- | ------------------------------------------------ |
| In the app: any connector, when the result fits                                       | The shape engine, value by value                 |
| A saved copy, uploaded files, and Postgres, MySQL, MariaDB or SQL Server that are cut | The source, with the edges written by the engine |
| BigQuery or MongoDB with a result that is cut                                         | Nobody, as today (`source_cannot_group`)         |

In the source it takes one more query, for the first and last date of the rows that count. With them the engine computes
the edges and writes them with `labelTree`, as a model does. A row that arrives between the two queries outside those
edges is not counted as one without a date: the widget says `source_changed`.

### Comparing with another period

With a level, **each date of the other period is read as if it were the day it is compared with, and then grouped**. It
is the rule of a model (0255) and its function (`pairedDays`):

- A month against the previous 45 days compares each day with its own, and then adds the month up.
- A week against a year ago compares seven days with seven days.
- By day and by week, a date with no pair goes in no period. By month, quarter and year a month is compared whole: March
  holds the 31 days of March.
- The dates that the query brings have to fall in the range asked for, on both sides, with the reasons of a daily series.
  Without a declared unit of stretches, in the other period not even one stretch begun before its range is taken: a date
  before it has nothing to be compared with, and would be left out without a word.

The range that is asked for, the rules and calendars, and the comparisons of a shape without a level do not change.

### Points that are stretches (0330)

A comparison can declare the unit of the points the dataset brings (`compare.unit`, 0330). The unit says which point
goes with which, the same with a level as without it; the level only says how the paired ones are added up.

| Unit of the points    | Which goes with which                      | Levels it can be grouped by               |
| --------------------- | ------------------------------------------ | ----------------------------------------- |
| None, `hour` or `day` | Each day with its day, as above            | All                                       |
| `week`                | Whole weeks, the same number of weeks back | All                                       |
| `month`, `quarter`    | The stretch the rule moves it to           | All; a shift that breaks them is an error |
| `year`                | The year the rule moves it to              | All, under the same condition             |

- With a unit of stretches, the other period may bring the one begun before its range, and it is compared. A period with
  no point from the other side says no date it was compared with.
- Weeks can be added up by month, quarter or year: each goes in the period of its first day, with the week it is paired
  with. One with no pair, as a week cut at the edge of the range, counts in its period on its side only, and so does a
  month or quarter begun before the range that a calendar of one's own does not pair. A month can then hold more weeks
  on one side than on the other. It is not refused: whoever builds the page decides whether to compare it.
- The hours that a change of time skips do not count here: with a level the points are added up by day or more.

### The cache

The cache of a dataset keeps rows, which do not depend on the shape. The key of a grouped query holds the whole query
asked of the source, and that query now carries the edges and the period of each stretch: another zone, first day of the
week, level or range of the data is another key.

### What is not a date

A level on a column that is not a date or a date and time is `wrong_type`, when the page is published and when it is
shown. A date written as text is not read as a date. A null stays a null and makes its own group, as today. Without rows
there are no groups. A column that arrives empty for whoever looks makes a single empty group, and a hidden one does not
exist. Filters, formulas and row permissions look at the column as it is, not at its period.

### Ten levels of CASE

`labelTree` wrote a binary tree, one level of `CASE` for each doubling of the periods. SQL Server
[admits ten](https://learn.microsoft.com/sql/relational-databases/errors-events/mssqlserver-125-database-engine-error),
and what goes around the tree adds up to two, so from 513 periods on (a year and a half by day) the statement passed the
limit: the server answers "Case expressions may only be nested to level 10", as the test of the dataset does with the
tree from before. A model writes the same tree. Now each node takes as many branches as needed to nest at most eight. Up
to 256 periods the text is the same as before.

## Limits

- No level from a `granularity` variable yet, although `control-granularity` writes one.
- Each widget with a level asks its source for the range of its dates, even if two widgets share the column.
- In the source, a column whose dates span more than 40,000 periods, or reach the year 9998, is not grouped
  (`date_span_too_long`), as in a model. Among them the usual "no end" date, `9999-12-31`. In the app it groups.
- Choosing a point of a grouped date gives the first day of the period, and a filter on the raw column takes that day
  only. It is what happens with a model today.
- The settings panel does not offer the level here. It is being built apart and will use this.
- Nothing on screen says that a month compares a different number of weeks on each side.
- In the source only the first and last date are read, so two stretches begun before the range are not told apart. In the
  app they are refused.

## How it was checked

- `packages/query/src/date-levels.test.ts`: figures added by hand, for each level. No rows, only nulls, a date without a
  time, an instant around midnight in three hours less than UTC, a week that crosses the year, comparisons, what is asked
  of the source, and the depth of the `CASE` with up to 40,000 periods. With the code from before, 36 of its 37 tests
  fail; the one that passes says that up to 256 periods the text did not change.
- `apps/web/src/server/query-date-levels.test.ts`: the same figures with every row and with the periods written in the
  source, in Postgres, the saved copy, MySQL, MariaDB and SQL Server: each level over a date, a date and time and an
  instant, in UTC, Santiago and Auckland, each first day of the week, filters, the rest row and comparisons. Writing the
  edges of an instant in another zone, not dropping the days without a pair and not casting a time to its date each make
  it fail. Points read as stretches give the same in both too, the one begun before the range included.
- The crossing with the declared unit has its section in `date-levels.test.ts`: whole ranges of weeks by month, weeks cut
  at the edges, and months begun before the range, with a shift and with a calendar of one's own.
- Through the app: the saved copy and both comparisons get the first day of the week, publishing rejects a level on
  what is not a date and says where, and the editor completes an entry with a level.
- Not tried: BigQuery and MongoDB, which do not group at the source; how long a `CASE` of thousands of periods takes; and
  a widget on screen, since no panel writes a level yet.
