# 0335. A dataset can declare the period represented by each date

Date: 2026-12-30. Status: proposed.

## Decision

A dataset starts with a name and a connection (0029). Its first successful draft run is the
first opportunity to inspect the data. Offer a one-time review then, before the first version,
and keep its answer separate from the definition. The person can turn off the review, skip the
question, confirm the proposed choice or choose another. Saving a draft or version alone never
accepts a suggestion. The Columns tab can set, change or clear the unit. Both places warn that
publishing affects comparisons on pages that inherit it.

Dataset definition v6 adds an optional `dateUnit` to a uniquely named date or datetime column.
It is independent of the numeric display unit. Versions 1–5 upgrade without declaring anything.
Remeasuring retains the declaration on the same name and type. Version comparisons include changes
and restoring a version restores its declarations (0028). The query queue needs only the previous
column settings. No page migration.

The unit describes the points the query already produces. For each comparison, use the result's
`compare.unit`, then a single bound granularity variable (0330), then the published column named
by the selected range (0176). Without those, use the original date or clock matching. Do not pick
another date by position or name similarity. This happens before the shared plan for rows, formulas
and source summaries (0312). Custom calendar pairs and model comparisons (0255) are unchanged.
The old preview hint stays available for pages without a declaration.

## Evidence for a suggestion

Use the entire dataset query, including its own SQL, without the preview cap. Bind unrestricted
date ranges to the complete supported calendar. Decline other parameters and constrained ranges
because a slice could look regular. Never remove a predicate from the author's query.
In one statement take distinct tuples of date columns, then for each column count non-null and
distinct dates and distinct weekdays and find both endpoints. Compare the non-null count with
the tuple count to detect even one missing date. Only a single summary row travels back.

Require four distinct dates (three intervals) and no nulls. For n dates over a span of d calendar
days, suggest day if d = n − 1, or week if d = 7 × (n − 1) and every date has the same weekday.
These equalities prove that every position is occupied. Weekday count matters because an off-grid
date could replace a missing week. Repeated dates add no evidence. Gaps, including holidays, give
no suggestion. Treat columns independently. Do not infer which one the range filters.
A business open one day per week can look weekly. Confirmation is essential.

A date has no clock or time zone. Datetimes always require a choice because offsets and clock
changes can obscure day boundaries. Comparisons keep the workspace clock. Month, quarter and year
are manual choices because the same counts cannot prove the calendar boundaries.

## Limits and access

Use the query engine again with the same actor, draft and source. It checks access on each call
(0032, 0273), including access to the entire connection for free SQL. Do not reuse a read approval
or review connections with a warning threshold, asynchronous warehouse jobs or without grouping
and weekday formulas. A two-second deadline includes waiting for a slot and signals cancellation.
Failure, an incomplete summary or a background run leaves the ordinary result usable. The first
successful run is identified per author in retained history. A saved measurement or a version
also stops automatic reviews in the editor. Suggestions are transient.

The direct draft API returns `dateSuggestions` beside the preview unless `skipDateReview` is set.
There is no dataset creation tool yet. The published-data tool `query_dataset` offers the same
review with `reviewDates: true`, under the agent's row permissions and only for requested visible
columns. `get_dataset` exposes the declaration. Neither tool writes a choice.

## Measurement

Local PostgreSQL 16, one million synthetic rows with 500 weekly dates, no result cache, five
pairs alternating order. Each run created a fresh dataset and requested a 1,000-row preview.
Computing a weekday for every duplicate originally hit the deadline under load. Deduplicating
before evaluating weekday gave the following times in milliseconds, with a single summary row
and a weekly suggestion every time.

| Round | Creation and preview | With review | Summary query |
| ----- | -------------------: | ----------: | ------------: |
| 1     |                   45 |         181 |           152 |
| 2     |                   50 |         215 |           183 |
| 3     |                   35 |         209 |           167 |
| 4     |                   35 |         187 |           152 |
| 5     |                   25 |         206 |           167 |

Median paired increase, 165 ms. Other sources, many date columns or many distinct tuples can
cost more and may reach the deadline.
