# 0255. Comparing periods in the data model

Phase and task: F5a · 4

Date: 2026-12-27. Status: built, not reviewed. F5a task 4, the engine part, and F3 task 23. It takes the
comparison of [ADR 0162](0162-period-comparison.md) to the engine of
[ADR 0237](0237-the-engine-that-computes-with-the-model.md), and with it `COMPARED` and `CHANGE` of
[ADR 0228](0228-formula-language-contract.md).

What is approved is what is compared with what, the computation of the change and that the person chooses the rule. The contract did not
say how it is shown in the model's answer or what happens with a breakdown by week or by an own calendar: what
was settled here is marked as **proposal**.

## What is compared with what

- **The rule is that of the question**: the previous period, a year before, so many days, weeks, months or years back, or a
  saved rule of the workspace. None is fixed in the code. The saved ones are read by whoever calls the engine
  (`comparisonRule`), with the permissions of the requester.
- **The range comes from the filters of the common date**, and has to have a start and an end (`range_not_chosen`). A list
  of loose days, or a moment with its time, is not a period that can be moved (`date_filter_not_comparable`).
- **Each day is compared with the one the rule says** (ADR 0162). The rows of the other period are read as if they had
  happened on the day they are compared with, so they fall in their row of the answer. **Proposal**: it holds for every breakdown by
  time, also a week, a period of the own calendar or any piece of calendar data. That is why a week
  against last year compares seven days with seven days, even if they do not start on the same day of the week.
- **The days that do not fit.** A month is compared whole: September against the 31 days of August. Broken down by month,
  quarter or year, the 31st counts in its month. Broken down by day, by week or by the own calendar it goes in no
  row, and the sum of the rows may not give the total. The answer says which dates were left without a pair in each period.
- **A calendar filter looks at the day it is compared with** (proposal). "Only the holidays" of this month is
  compared with those same dates of before. To compare a movable holiday with last year's there is the rule of an
  own calendar, which says which day goes with which.
- **Everything else belongs to the real day of the row**: its permission, the validity of a relationship, the exchange rate and the
  conditions written inside a formula.
- **A table with one piece of data per month** is compared by months. Against seven days back it cannot: its figure comes out the same, and the
  earlier one goes empty with its warning (`grain_not_available`).
- **Snapshots**: each period takes its own. The end-of-month one is compared with the end-of-month one of the other.

## How it comes out in the answer (proposal)

- Each measure brings three more columns with its same name and `part`: `comparison` (the earlier figure), `difference` and
  `change` (`difference / |comparison|`). What is not a number brings only the first.
- `comparison` says the two ranges, whether the period has not ended yet and which dates were left without a pair.
- **What only existed before also has its row**: a store that stopped selling is seen, and its current figure goes empty.
  ADR 0162 delivers them apart; here they go together so that the order, the first N and the rest row count them.
- **A currency that only existed before does not prevent ordering** or asking for the first N by the current figure or by a
  measure with `CHANGE`, when the current one comes in a single currency: the other has its column, and nothing else. If both are in the requested period, ordering
  still asks to choose one (`mixed_units`).
- A warning that speaks of the other period carries `compared: true`. One cannot order by the change with those columns:
  for that a measure with `CHANGE` is asked for.
- Where there were no rows, counting gives zero. Where there is nothing to compare with (29 February against a year without it) it goes empty.

## `COMPARED` and `CHANGE`

- They use the period of the question. If the question does not compare, the measure goes empty with the warning `comparison_required`.
- A measure that already uses them is not compared again: it brings only its column.
- `COMPARED` does not accept a share (`TOTAL` inside), as ADR 0228 says. Its comparison comes out by itself on
  asking: the earlier part over the earlier total.

## How it is written for the source

The first thing done was one condition per day of the other period, repeated in every place that uses the date. A
source that compiles its queries took longer preparing it than adding up: one year by day, 28 seconds with 280,000 rows.
Now the query does not grow with the days that are asked for:

- **By day what is written is how many days the date is shifted**, and consecutive days shifted the same go in a single stretch.
  "A year before" changes only at each 29 February. The date templates the connector declares for
  formulas write it; with one that does not declare them it goes back to one condition per day, with the same figures.
- **By week, month or another period**, one condition per period.
- **A moment with time** needs the edge of each day in the model's zone, one condition per day, the same as on breaking down
  by day without comparing.
- **Only the days that have rows are written.** If while computing a row of a day that there was not arrives, the
  question is computed again, as the engine already did.
- The days without a pair are removed only if there are any, and only those are written.

Measured in Postgres with 280,000 lines (with a date) and 155,000 sales (with a time) of two years, against a year before:

| Range and breakdown         | Date, not comparing | Date, comparing | With time, not comparing | With time, comparing |
| --------------------------- | ------------------- | --------------- | ------------------------ | -------------------- |
| A year by day               | 0.3 s               | 1.0 s           | 2.7 s                    | 5.1 s                |
| A year by week              | 0.7 s               | 1.7 s           | 2.0 s                    | 2.8 s                |
| Two years by day            | 0.3 s               | 1.0 s           | 4.5 s                    | 6.6 s                |
| Two years by week           | 1.3 s               | 1.8 s           | 3.1 s                    | 4.6 s                |
| 77 years asked for, by day  | 0.3 s               | 1.3 s           | 3.4 s                    | 6.1 s                |
| 77 years asked for, by week | 1.3 s               | 2.5 s           | 2.4 s                    | 5.3 s                |

Joining the query with a table of days was ruled out: the source does not know how many rows are left and may walk it whole
for each one (two years by day, 14 seconds).

## Permissions

The other period uses the same paths and the same policies. What is read from the calendar of the day a row is compared
with requires being able to see both days, its own and that one: if not, the name of a day the person does not see would come out in a
breakdown. Whoever does not see the date of a table cannot compare, because they cannot filter by it either.

## Assumptions, and what happens if they fail

- **The two queries read the source at different moments** (ADR 0237). If rows come in between one and the other, the change
  counts them on one side. Nothing is saved or lost.
- **The range fits in 40,000 days.** A longer one is rejected (`date_span_too_long`), it is not cut.
- **An own calendar that groups days in no order** is written with one condition for each day with rows, and
  it will be slow with several years. Those that shift whole weeks or months stay in few stretches. The figure is the same.
- Comparing makes at most twice the queries. Over five million rows, 18 months against the
  previous year take about 3 seconds ([ADR 0265](0265-large-tables-use-the-date-index.md)).

## Tests

In `model-engine.test.ts`, against Postgres. 120 random questions (five rules, four ranges, ten classes of breakdown and
two configurations of zone, week and year) give the same as the calculation by hand. Twelve measures of all classes, in five
situations of currency, snapshots and permissions, give what the other period gives on being asked alone, with its same warnings. On
breaking 54 parts of the code on purpose, the suite notices 52: the other two only lengthen the query text. A test counts the conditions comparing adds,
from one day to 77 years and for each class of breakdown, and another puts in a sale of a new day halfway through the computation.

## What is missing from task 4

- Reading the saved rules and calendars of the workspace from the app (F5a task 6 connects it).
- The texts of the warnings and the new columns on screen.
