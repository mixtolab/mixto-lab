# 0312. A comparison is calculated like the figure it goes with

Phase and task: The team, 29-Dec

- State: accepted
- Date: 2026-12-29
- Changes: 0264 (its «Limits»), 0162 (weeks, repeated hours and the month in progress), 0183 (point 3) and the
  page document of 0151, which goes to version 4.

## Context

A widget said «Couldn’t compare» or left every point without data, with the data there. Four causes, each
reproduced with invented data:

1. **More rows than the cap.** The figure is calculated in the source when its rows do not fit under
   `QUERY_MAX_ROWS` (ADR 0226). The comparison only worked over the rows, so it failed, and the page threw the reason
   away.
2. **An own calendar.** Whoever only views a page could not read the dataset of the calendar: the published
   version does not declare it (ADR 0183).
3. **A month in progress.** Twelve days of March went against all of February, with no way to ask for anything else.
4. **Dates that do not exist on the other side.** Against a year ago, no week starts on the same date, so a whole
   series said «no data». The hour that repeats when the clock goes back said the same, although the day before does
   not have it.

## Options

For the first cause:

1. **To raise the cap.** It moves the limit and brings millions of rows to add them up here.
2. **To write the comparison as a single query with both periods.** It is one trip, but the alignment (calendars, weeks,
   29 February) would have to be written again in the SQL of each source, and it could give something else.
3. **To summarize each period in the source and pair the two summaries here.** The same pairing as always, over few rows.

For the calendar:

1. **To declare it in the page's datasets.** The rule can change its calendar after publishing.
2. **To reject on publishing a rule with a calendar.** It takes away a comparison that works for whoever builds the page.
3. **The published page opens the calendar of the rules it names.**

## Decision

Option 3 in both.

### Rows that do not fit

- If either period is cut, the source summarizes it (`compareInSource`), and both summaries go through the same alignment
  as the rows (`compareShaped`). A test asks for the same shapes with the rows in memory and with a cap that they do not fit
  under: the figures have to be the same.
- It is also tried when both periods together do not fit in the memory of a shape.
- If the widget shows the first groups and the rest, the other period is asked only for those groups, and then for the
  rest without them.
- With scattered calendar dates, only those dates are asked for.
- **It still says it cannot** if the groups themselves are more than the cap, if a formula uses `COMPARED` or `CHANGE`
  (they need the rows to order and cut, ADR 0283) and in a list that does not group. A similar figure is never given.

### Why it could not be compared

The widget receives a cause from a closed list (`COMPARISON_FAILURES`) and says it in the person's language. It names no
columns, parameters or datasets: whoever views the page did not build it. A new reason in the engine does not compile until
its cause is decided.

### The calendar of a rule

- A published page opens the datasets it declares and **the calendar of the comparison rules it names**, as the rule is today.
  A draft opens nothing. The rows of the calendar are used to compare and never reach whoever views the page.
- Row and column access holds all the same: whoever cannot see part of the calendar is told so and gets the figure without
  its comparison.
- As with a declared dataset, giving it asks for being able to read it. Saving or publishing a page that names a rule with
  a calendar, and saving that rule, ask for `query.edit` on the dataset of the calendar. Without this, someone who only
  edits pages could open any dataset with a rule.

### Up to the same point

- `compare.until: "same_point"` in the page document (version 4). Without it nothing changes: pages already saved are still
  compared against the whole period, and the widget says so.
- The rule is that of the whole period and it stops at the day that corresponds to today, in the workspace's zone. Twelve
  days of March go against 1 to 12 February, not against the twelve days before. On 30 March, against February, it
  stops at the 28th. On the last day it is already the whole period.
- **The current figure may not count anything after today**, because the other side would not have it: a goal loaded for
  the whole month, an order with a future date. The same query is asked with its range cut at today; if a compared figure is
  not the same, it is not compared and it is said. It is not a filter on the date column of the dataset (ADR 0176): a query
  can filter by day and only bring the week, and the goal of the rest of this week would go in. It is one more query for
  each range, and in a series the points after today do not count.
- Today has not ended, so the change is still shown without saying whether it is good or bad, as in any period in
  progress.

### Weeks, months and hours

- **Weeks.** If the shift is not of whole weeks and the series is of weeks, every point goes back the same number of
  weeks, the closest to the shift: 52 for a year. A week of the edge that brings other days than its pair has no
  counterpart: comparing two days with one would give a false change.
- **Stretches that never meet** (months against so many days back) are an error with its cause, not a series without data.
- **Hours.** One that does not exist on the other day, because the clock repeats it or skips it, is `no_counterpart`. One that exists
  and has no rows is still `no_comparison`.

## Where it lives

- `packages/query/src/compare.ts` pairs, `source-compare.ts` asks the source, `compare-dates.ts` and `compare-times.ts` say
  which weeks and hours correspond.
- `apps/web/src/server/query-compare.ts` decides which way each comparison goes; `shape-compare.ts` pairs in the shapes
  thread.
- `apps/web/src/server/comparison-failure.ts` has the cause of each reason.
- `apps/web/src/server/query-run.ts` (`pagePublishesDataset`), `pages.ts` and `comparison-rules.ts` have the access to the calendar.

## Cost

Two million invented rows in Postgres, 300 stores, 100,000 rows of cap, three times each without cache, on a laptop with
other work running:

| What the widget shows     | Without comparing          | Comparing                    |
| ------------------------- | -------------------------- | ---------------------------- |
| A total                   | 520 to 586 ms, 2 queries   | 844 to 1,237 ms, 3 queries   |
| A daily series            | 677 to 934 ms, 2 queries   | 818 to 1,011 ms, 3 queries   |
| The first 10 and the rest | 812 to 1,045 ms, 3 queries | 1,439 to 2,050 ms, 5 queries |

Before, the comparison was not calculated. When the rows fit, nothing changes: one query for each period. Up to the same
point asks once more for the current period, cut at today.

## Limits

- The editor does not offer «up to the same point» yet: it is in the document and in the engine.
- The first groups with a date among them ask for all the groups of the other period, and those have to fit under the cap.
- Data that arrives late counts as today: if the last load was yesterday, one more day enters on the other side.
- The metrics of a model on a page are still not compared (ADR 0264).
