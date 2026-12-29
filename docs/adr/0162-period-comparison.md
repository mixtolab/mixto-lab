# 0162. Period comparison and its two alignment rules

Date: 2026-11-26. Status: accepted, reviewed. F2 task 7. What is marked as a proposal was not asked for by
the plan.

## Context

The rationale of F2 ("Data binding") asks that the engine request the same dataset with the range shifted,
align the two series and deliver value, comparison and variation. The rule is defined by whoever builds the
page (the team's answer 4): a shift, a calendar of their own, or a query that already brings the comparison
column. The page document already names it (ADR 0151, `compare`) and the shape engine already groups and
measures (ADR 0160).

## The two alignment rules

Aligning is saying with which date each date is compared. There are two rules:

1. **Shift** (`shift`): so many days, weeks, months or years back.
2. **Own calendar** (`calendar`): a dataset of the person says, date by date, with which one it is compared.

The third form of the rationale, a column the query already brings (`compare.against.kind = "measure"`),
does not align dates: it neither shifts nor queries again.

**Why these two and not others.**

- **Not by position** (the first point with the first, the second with the second). With a day without data
  in either of the two series, everything that follows ends up shifted and looks right. Rows are paired by
  key: the equal dimensions and the date passed through the rule.
- **Not "same date" and "same weekday" as two ready-made rules** (the default value of question 4, before
  the team's answer). Both are shifts the person chooses: one year back is the same date; 52 weeks back, the
  same weekday. Bringing them ready-made would be a rule of the product.
- **No factory calendar or holiday.** A retail calendar or a movable holiday is known only by whoever uses
  it: it goes as their data.

`previous_period` and `previous_year` of the document are shifts. `previous_year` is one year.
`previous_period` (proposal): if the range is whole months, it goes back as many months as it has (month,
quarter or year before, like `resolveRangePreset` with `previous`); if not, as many days as it lasts. A
28-day range that happens to be a whole February counts as a month: it is compared with the whole January.

## Each date with its partner

The table is checked in `compare.test.ts` (with the real shape engine), in `compare-dates.test.ts` and, for
the clock changes, in one northern and one southern zone.

| Case                                      | Shift                                          | Calendar                                                                             |
| ----------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| 29 February against a year without it     | No partner (`no_counterpart`)                  | Whatever it says; without a row, error                                               |
| 29 to 31 March against a 28-day February  | No partner. The 28th is not repeated           | Two dates against the same one is an error                                           |
| A week that crosses the year              | Day arithmetic                                 | Whatever it says                                                                     |
| The month in progress (whole month range) | Against the whole previous month; `inProgress` | Whatever it says, for the whole range: one that reaches only today is `missing_date` |
| A day without data in the current one     | The point comes out in `comparisonOnly`        | The same                                                                             |
| A day without data in the previous one    | `no_comparison`                                | The same                                                                             |

- **Without a partner it is `null`, never "the most similar one"** (proposal): trimming to the 28th would
  count that day several times.
- **The range that is asked for** (`shiftRange`). In months and years, an end that does not exist is brought
  inward. If the range is whole months, it is compared with whole months: February against the 31 days of
  January. Every partner falls within the asked range (a test over more than 10,000 pairs checks it). Not
  the other way round: there may be asked dates that are the partner of none. They count in the comparison
  total (it is the whole previous period) and in the series they come out in `comparisonOnly`. That is why
  **the comparison total may not be the sum of the aligned series**.
- **The month in progress is not trimmed** to the days elapsed (proposal): it would be a product rule.
  `periods.inProgress` comes out so that the screen can say it. Whoever wants "up to today against up to the
  same day" chooses a range that ends today.
- **Calendar.** The partners have to be earlier than their date and at most 36,600 days back (proposal: that
  is what "out of range" means). The comparison is **exactly** the set of partners. If it is not a
  continuous stretch, the source rows are filtered by date before the shape, so totals and shares come only
  from them; if the result does not bring that date (a total), it is `calendar_not_contiguous` and not a
  total with extra days.

## Clock changes

A plain date is day arithmetic. A `datetime` is compared by **the clock of the workspace's zone**: 09:00
with 09:00. The hour that repeats when the clock goes back is two points, first with first and second with
second; the one that does not exist when it goes forward has no partner. If **all** the points of both sides
are the first instant of their day, the series is daily and only the date counts: that way a day that starts
at 01:00 is compared with one that starts at 00:00. The zone comes from the workspace's configuration.
Assumption: no zone changes twice within one hour (the offset is asked at the edges of each hour). If it
failed, the points of that hour would be read with the wrong clock.

### In which zone the source cuts the days

The range travels as dates, and the query of each dataset cuts the days. If it returns instants, the series
is aligned with the clock of the workspace's zone, and that is only correct if the query cut the days in
that same zone. That is not what happens by default: the Postgres connector opens the session with
`TimeZone=UTC` (`packages/connector-postgres/src/connection.ts`), so a `timestamptz` filtered as is gets
filtered by UTC day.

It was measured with a source of one value per hour that delivers the asked UTC day, in a zone behind UTC and
with the clock change between the two periods: the tolerance of "one point before the range" accepted the
evening before, and one hour came out `no_comparison` although the source had it (it falls outside the UTC
window of the shifted range). Also tolerating one day after, for the zones ahead of UTC, repeated the defect.
Limiting the series to `date` columns removed the comparison by hour and the clock changes the task asks
for. That is why (proposal):

- a `date` column and a time **without** a zone stay the same: a bucket may fall before the range;
- an **instant** before the range only counts if it is the start of its day in the workspace's zone (a
  bucket cut in it), and only one; after the range, none;
- if the extra instant belongs to the day next to it, the reason is `date_dimension_other_zone`: the query
  has to cut the days in the workspace's zone, or return the date as `date` or as a time without a zone.
  Further away, it is `date_dimension_outside_range`.

Totals without a date in the result are not looked at: they are over the source's days, the same in both
periods. **Assumption:** the check sees the source's zone through the hours it delivers. If a source cuts in
another zone and has no data at the edges of that request, it passes; with a clock change between the
periods, an edge hour may come out `no_comparison`. No data is lost or changed, and nothing is paired that
does not correspond.

## Value, comparison and variation

For each measure: `{ value, comparison, variation: { delta, ratio, status } }`. `delta` is
`value - comparison`, exact in `integer` and `decimal` (the arithmetic of ADR 0160). `ratio` is
`delta / |comparison|` (proposal: the absolute value, so that the sign is that of the change). **With a zero
or null comparison, `ratio` is `null` and `status` says why**; never `Infinity` or `NaN`.

| `status`                                                                  | `delta`          | `ratio` |
| ------------------------------------------------------------------------- | ---------------- | ------- |
| `ok`                                                                      | number           | number  |
| `zero_base`                                                               | the value        | `null`  |
| `no_comparison`, `no_value`, `no_counterpart`, `not_comparable`, `masked` | `null`           | `null`  |
| `too_large` (only with floats or quotients that do not fit)               | number or `null` | `null`  |

On a rest row (`limit.rest`), the comparison is the rows of the other period that are not from the groups
that remained. A share, a running total and what comes from them cannot be taken from those rows:
`not_comparable`.

## What is not compared

These are `validation_failed` or `forbidden` errors with `details.reason = "comparison_not_applicable"` and
`details.problems`, each `{ path, reason, params }` as in the document (ADR 0151, point 4). The path is that
of `compare` in the document. The calendar ones hang from `<ruta>/against/calendar`, and those of its rows
go on down to the cell: `.../rows/3/<columna>` or `.../dates/<fecha>`.

- Rules: `rule_not_found`, `rule_not_in_page`, `unknown_variable`, `invalid_value`.
- Range: `range_param_missing`, `range_param_ambiguous`, `range_param_unknown`, `range_not_chosen`,
  `comparison_range_rejected` (the dataset does not admit the shifted range) and `range_param_not_applied`
  (the dataset's query does not apply the range: see "Changes from the review").
- Calendar: `calendar_not_found`, `calendar_forbidden`, `calendar_failed`, `calendar_column_missing`,
  `calendar_wrong_type`, `calendar_masked`, `calendar_truncated`, `calendar_not_contiguous`, and for its
  rows `invalid_date`, `missing_value`, `duplicate_date`, `missing_date`, `out_of_range` (a list with the
  document's cap, 100).
- Result: `nothing_to_compare`, `against_not_numeric`, `duplicate_key`, `comparison_truncated`,
  `date_filter_not_comparable` (a filter of the shape on a date would trim the other period),
  `date_dimension_ambiguous`, `date_dimension_outside_range`, `date_dimension_other_zone`.
- Between the two queries: `dataset_changed`, `access_changed`.

A comparison variable that asks for a rule can only name **one the page already names** (proposal): that way
the web address adds no rules or calendars, and it is known in advance which datasets the page uses.

## The saved rules

- Table `comparison_rule` (migration 0039): workspace, name unique in the workspace, the `comparison-rule`
  v1 document with its schema version, and `revision`.
- Routes: `GET` and `POST /api/w/[slug]/comparison-rules`; `GET`, `PATCH` and `DELETE` at
  `/comparison-rules/[ruleId]`. **All require `page.edit`** (proposal: the rules belong to whoever builds
  pages; whoever views does not read them, the server applies them for them). Each change goes to the audit.
- The **name does not change**: pages name it by it (proposal). Changing requires `baseRevision` (409
  `stale_rule`). A change takes effect right away on the published pages that name it.
- Deleting a rule used by the published version or the latest one of a page asks for confirmation. Cap: 500
  per workspace.
- Saving a calendar one requires that its dataset be published in the workspace and bring both columns as
  dates. The calendar is not a foreign key: deleting its dataset is allowed, and the rule is left with its
  error.
- **The calendar is a dataset in use** (`pageDatasetsInUse` in `@mixto/core`): publishing looks at it
  (`broken_comparison_calendar`, which takes the rule and its datasets `for share`), and so does a
  dataset's "where it is used", which adds the rule (`comparison_rule`) and the pages that name it. The
  query that looks for those pages repeats in SQL the places of `pageComparisonRuleNames`; a test compares
  the two.
- Two changes at once: creating takes the workspace row (`for no key update`) to count the cap; changing
  and deleting, that of the rule; saving a calendar takes its dataset `for share`. The waits are cut by the
  pool's statement deadline (ADR 0088).

## The entry point in the app

`runComparedQuery` (`apps/web/src/server/query-compare.ts`).

- Everything comes out of `runQuery` with the actor of whoever asks: the current data, the other period and
  the calendar. **The calendar can be in another connection of the same workspace** (the orchestrator's
  decision, 2026-11-26): whoever defines the rule names it on purpose, and it is read with the access of
  whoever views. From another workspace it does not exist (`calendar_not_found`). The other period comes
  from the same dataset.
- If the viewer's access hides rows or columns of the calendar from them and with what they see it cannot be
  aligned, the answer is `calendar_forbidden`, not "dates are missing".
- **What is denied goes to the security log** (ADR 0122). A `forbidden` that comes out as a notice does not
  go through `handleApi`: the entry point records it, one line per reason and per request. Whoever calls it
  passes it the log (`securityLog`, mandatory) and the request data (`requestInfo`).
- The range is resolved once, with the same instant, and travels fixed in both queries.
- If the two queries did not run on the same version and connection (it is read from `query_run`), or the
  access decision of whoever asks is different at the end, there is no comparison. Assumption: access does
  not change and change back in the middle of a request; if it happened, the variation would mix two scopes
  the person had, and the next request already comes out right.
- A comparison that fails does not leave its shape without current data, and is never replaced by another.
- **How many queries.** That of the current data, one for each different range that has to be shifted and
  one for each different calendar. A request admits up to 2,200 shapes (`SHAPED_RESULTS_MAX`: 200 widgets
  times 11 results), so that is the cap of different ranges. They go one at a time, each with the engine's
  deadlines, and whoever stops waiting cuts the remaining ones (`signal`). The list of remembered queries
  lives as long as the request.
- **`request.limits` applies to all of them, the calendar included** (proposal). It can only lower limits:
  it is what whoever asks is willing to spend on the request. If with them the calendar arrives cut, the
  answer is `calendar_truncated`, never a half alignment. Task 8 must not lower `maxRows` thinking of what a
  widget draws: it would also cut the rows the shapes come from.

## Assumptions

- **The only date dimension of the result is the date the range filters.** The document does not say which it
  is. What can be checked is checked: no point after the end of the range and at most one before the start
  (the week or month already begun), in both periods (with instants, what "In which zone the source cuts the
  days" says). If another date (the buyer's sign-up date, with the range on the purchase) fitted entirely
  within those limits, it would be shifted as if it were that of the range and the comparison would pair
  rows that do not correspond. No data is lost or changed. Closing it requires the document to name the date
  (version 2). Because of the same check, a query that deliberately brings more dates than its range cannot
  be compared by series.
- The measure columns of a shape that does not group are those the published version marks as a measure.

## Cost, measured

`pnpm exec tsx packages/query/src/measure/compare-measure.ts America/Santiago` (100,000 rows per side, Node
24.22.3, median of 5, development machine). "Two shapes" is applying the shape to each result, which would be
done anyway; "Compare" includes them.

| Case                              | Two shapes | Compare |
| --------------------------------- | ---------- | ------- |
| total                             | 21 ms      | 19 ms   |
| one group per row (day and store) | 120 ms     | 281 ms  |
| 200 groups, first 10 with rest    | 40 ms      | 59 ms   |
| a different instant per row       | 116 ms     | 589 ms  |

The machine was loaded by other jobs: the proportions are more useful than the figures. Reading instants is
the expensive part, and that is why the zone's offset is asked of `Intl` once per hour and not once per
instant. It is synchronous work, like the shape engine. It was not measured with more than 100,000 rows.

## For the tasks that follow

- **Task 21 (editor).** The screen to create and edit rules goes there: here there is only an API (the
  orchestrator's decision, 2026-11-26). It also translates with es and en keys the reasons above and
  `broken_comparison_calendar`.
- **Task 8 (batch route).** It calls `runComparedQuery` with the published page: the shape, `compare` with
  its path and `pageRules` (`pageComparisonRuleNames`) come from it, never from the request. For the
  permission and the references, the datasets are `pageDatasetsInUse`. Today `runQuery` asks for
  `query.edit`: whoever only views cannot ask for any of this yet.
- **Task 26 (context for agents).** The datasets in use come from `pageDatasetsInUse`.
- **Uses of a dataset without a name.** Whoever cannot see where a use comes from receives it with an empty
  `name` (pages, ADR 0159, and now rules), and the schema change notice joins the names as they are. Today
  it does not happen: every factory role with `query.edit` has `page.edit`. F4's custom roles have to say
  "other uses" instead of an empty name.
- **Tasks 9 and 12 to 15.** Each `status` and each reason has to be seen as states; `forbidden` is that of
  no permission. `comparisonOnly` are the gaps in the current series.
- **Task 17 (toggle).** With the v1 document, a toggle only offers the rules the page already names in a
  widget or in a default value. To offer several, the document needs the list of options of the variable.
- **Whoever writes a dataset with `timestamptz`** and wants its series compared cuts the days in the
  workspace's zone. Having the engine pass that zone to the query, instead of writing it by hand, is a
  possible improvement.
- **Version 2 of the document.** Name the date dimension of a comparison.
- A total against a calendar with skipped partners would need the shape to be able to filter by a list of
  dates before grouping.

## Changes from the review

Reviewed by: Opus 5.5, high (2026-11-26).

### A range that does not reach the source gave a false 0 % (serious, of the phase)

The comparison asked for the other period by changing the value of the range parameter, but nothing proved
that the value reached the query. If it does not, the two queries are the same and the variation comes out
`0`, `status: "ok"`: a false number without warning. It was provoked with two made-up sales datasets, with
the total of March against February (257 came out against 257):

1. the query declares the range and does not name it (it names it only in a comment);
2. the query names it in an optional block `[[ ... ]]` next to another parameter that was left empty: the
   whole block is left out, and the range with it.

**Fix.** It is tested with the compilation that really runs (the dialect of the connection or of the store,
and the blocks resolved with their values), not by reading the text separately:

- `prepareQuery` (`packages/query/src/compile.ts`) returns `applied`: the parameters that entered the final
  text. The same pass that writes the text decides it.
- `runQuery` (`apps/web/src/server/query-run.ts`) admits `requireParameters`, only for whoever calls from
  inside the server: the query route does not take it (its body is strict and a test looks at it). If any
  did not enter, `validation_failed` with `parameter_not_applied`, **before** the cache key: the stored
  result of that same query is not served either (tested with a warm cache).
- `runComparedQuery` asks for it in the query of the other period and returns it as
  `range_param_not_applied`, with the path of `compare`. The current data arrives all the same.

Like the other reasons of this ADR, `range_param_not_applied` does not yet have a text in es and en: no
screen shows comparisons. The task that draws them translates them (9, 12 to 15 and 21).

Assumption: if the range value enters the text, it filters. A query that names it without filtering with it
(`select {{periodo.from}} as desde, ...`) passes the guard; it cannot be known by reading the text.

### The first open one: another date that fits in the range

**(a) It cannot be refused with the v1 document.** To refuse "when it cannot be proved that it is the range's
date" something that names it is needed, and nothing does: the dataset's `date_range` parameter says name,
default value and `maxDays`; the page's `date_range` variable, name and default value; and the query text
knows which parameters it uses, not which result column is the date they filter. With that, "it cannot be
proved" is always true, and refusing it would be refusing every series. The guard above does not close it:
it proves that the range reaches the source, not by which column it filters (the purchase) nor that it is the
one the shape groups by (the sign-up). What "Assumptions" says still holds.

**(b) What closes it (proposal for the team: it changes an approved contract).** Have the dataset say which
column of its result carries the date of the range:

- **Field:** in the dataset definition, the `date_range` parameter adds `column: string | null`, the name of
  the result column that brings the date the range filters (or the bucket derived from it: the week, the
  month). It goes in the dataset and not in the page because whoever writes the query knows it, and all
  pages inherit it.
- **Conversion:** the new version of the definition puts `column: null` in each existing `date_range`. With
  `null`, a shape with a date dimension is not compared (`date_dimension_unproven`, with its path); a total
  is, because the guard of this review already proves that the range arrives. With a name, the date
  dimension has to be that column. Publishing a version checks that the column exists and is `date` or
  `datetime`.
- The other way out, `compare.dateField` in page document v2, leaves the answer to each page and repeats it
  in each one.

### The second open one: a source that cuts the days in another zone

It is a defect of the source, not of the comparison: the query filters by UTC day (the connector's session is
in UTC) and the series is read in the workspace's zone. When the source brings hours of the day next to it,
the comparison says so (`date_dimension_other_zone`, with its path). When it brings nothing at the edges, it
is not noticed: with a clock change between the periods, an edge hour comes out `no_comparison`, which says
"no data" although the source has it in another window. It never pairs what does not correspond or gives a
false number. There is still no text the person sees (no screen draws comparisons). The correct thing is in
the query: cut the days with `{{workspace.timezone}}`.

### The cost

The table of "Cost, measured" is reproduced with the same harness (Node 24.22.3, load of 9 to 11): 18, 283,
55 and 592 ms in the "Compare" column.

The queries to the source were counted with a temporary test of the entry point against real Postgres, which
did not stay in the repository: 40 shapes with shifts of 1 to 40 days made 41 queries, one at a time, in
640 ms over a table of nine rows. It is one more per different range (the remembered list goes by
`[parámetro, desde, hasta]`), without a cap of its own: the only one is `SHAPED_RESULTS_MAX`, so a request
can make 2,201 queries. How long it lasts is bounded only by each one's deadline (up to 2,201 times the
connection's deadline) and by the signal of whoever stops waiting. It does not hang, because each query has
its deadline and the signal cuts the remaining ones, but nothing of the comparison itself protects the
source. It is left as a minor item of the review: a cap of different ranges per request, with its reason in
each shape that goes over it.

## On merging task 11 (format function, ADR 0164)

The single-format rule (`scripts/check-format.mjs`) entered main after this task and went red on
`compare-times.ts`, which uses `Intl.DateTimeFormat` to read the offset of a zone, not to write text. ADR
0164 puts that use (the zone arithmetic of `query`) among the exceptions that are declared, and so it was
declared. What it does not close: there are already four files that read the zone each in its own way
(`dates.ts`, `cache-expiry.ts`, `query-run-prune.ts` and this one). A single reader in `@mixto/core` goes in
another change, which deletes the four exceptions.

## Note of 26-Nov-2026: the date of the range (ADR 0176)

The first open one of the review was closed with proposal (b): the dataset definition moved to version 3 and
its `date_range` parameter says `column`. With `null`, a shape with a date dimension
is refused with `date_dimension_unproven`; with a name, the dimension has to be that column
(`date_dimension_not_range`). The assumption "The only date dimension of the result is the date the range
filters" is no longer assumed: the dataset says it. Details in ADR 0176.

## Note of 2026-11-27: the rule that arrives through the address (task 10, ADR 0178)

A variable value that names a rule the page does not name no longer reaches the engine from the web
address, the preference or the data request: `parseVariableValue` rejects it, the variable takes the page's
value and, if it came in the address, that is said. `rule_not_in_page` remains in the engine for whoever
calls it with other values.

## Note of 2026-11-27 (ADR 0177, fix)

Since ADR 0177, publishing a page also runs `pickRangeParam` and `comparePeriod` without rows over the
columns and parameters of the published version of the dataset: `range_param_missing`,
`range_param_ambiguous`, `date_filter_not_comparable` and the three column `date_dimension_*` no longer
reach whoever views a freshly published page. The other reasons still come out only on viewing.

## Note of 27-Nov-2026: the zone reader of core (ADR 0187)

`compare-times.ts` no longer builds its `Intl.DateTimeFormat`: it reads the zone with `zoneClock` of
`@mixto/core` in its form for series, which asks for the offset at the edges of each hour and remembers them
while the reader lives, as before. An instant of 0001-01-01 or of 9999-12-31 that in the zone falls inside
the calendar is read; before, it gave `date_out_of_range` because it asked for the day before. The cost of
"a different instant per row" stayed the same or lower, also with a shuffled series of more than 10,000
hours (ADR 0187, "How it is checked" and "Changes from the review").
