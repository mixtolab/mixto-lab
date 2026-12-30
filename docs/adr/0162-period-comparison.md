# 0162. Period comparison and its two alignment rules

Phase and task: F2 · 7

Date: 2026-11-26. Status: accepted, reviewed. F2 task 7. Anything marked as a proposal was not
requested.

_Note of 2026-12-29:_ [ADR 0312](0312-a-comparison-is-calculated-like-the-figure.md) adds to the table below. A series of weeks against a shift that is not of
whole weeks goes back a whole number of them; an hour that does not exist on the other day is `no_counterpart`; the month
in progress can be cut at the same point; and a result that does not fit is compared in the source.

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

The range travels as dates, and each dataset's query cuts the days. If it returns instants, the series
is aligned by the workspace zone clock, correct only if the query cut days in that zone. That is not the
default: the Postgres connector opens sessions with `TimeZone=UTC`
(`packages/connector-postgres/src/connection.ts`), so a `timestamptz` filtered as is gets UTC days.

Measured with a one-value-per-hour source delivering the requested UTC day, in a zone behind UTC with a
clock change between periods: the "one point before the range" tolerance accepted the previous evening,
and one hour came out `no_comparison` although the source had it (outside the shifted range's UTC
window). Tolerating one day after too, for zones ahead of UTC, repeated the defect. Limiting series to
`date` columns would lose hourly comparison and the clock changes the task requires. Hence (proposal):

- a `date` columns and times **without** zone are unchanged: a bucket may fall before the range;
- an **instant** before the range counts only if it is its day's start in the workspace zone (a bucket
  cut there), and only one; after the range, none;
- if the extra instant belongs to the adjacent day, the reason is `date_dimension_other_zone`: the query
  must cut days in the workspace zone, or return `date` or zoneless time. Further out,
  `date_dimension_outside_range`.

Dateless totals are not checked: they cover the source's days, identical in both periods.
**Assumption:** the check sees the source zone through delivered hours. A source cutting in another zone
with no data at request edges passes; with a clock change between periods, an edge hour may come out
`no_comparison`. No data lost or changed, nothing wrongly paired.

## Value, comparison and variation

For each measure: `{ value, comparison, variation: { delta, ratio, status } }`. `delta` is
`value - comparison`, exact for `integer` and `decimal` (ADR 0160 arithmetic). `ratio` is
`delta / |comparison|` (proposal: absolute value, so the sign matches the change). **With zero or null
comparison, `ratio` is `null` and `status` says why**; never `Infinity` or `NaN`.

| `status`                                                                  | `delta`          | `ratio` |
| ------------------------------------------------------------------------- | ---------------- | ------- |
| `ok`                                                                      | number           | number  |
| `zero_base`                                                               | the value        | `null`  |
| `no_comparison`, `no_value`, `no_counterpart`, `not_comparable`, `masked` | `null`           | `null`  |
| `too_large` (only with floats or non-fitting quotients)                   | number or `null` | `null`  |

On a rest row (`limit.rest`), the comparison is the other period's rows not in the remaining groups.
Shares, running totals and derivatives cannot come from those rows: `not_comparable`.

## What is not compared

`validation_failed` or `forbidden` errors with `details.reason = "comparison_not_applicable"` and
`details.problems`, each `{ path, reason, params }` as in the document (ADR 0151, point 4). The path is
`compare`'s. Calendar ones hang from `<ruta>/against/calendar`, row ones down to the cell:
`.../rows/3/<columna>` or `.../dates/<fecha>`.

- Rules: `rule_not_found`, `rule_not_in_page`, `unknown_variable`, `invalid_value`.
- Range: `range_param_missing`, `range_param_ambiguous`, `range_param_unknown`, `range_not_chosen`,
  `comparison_range_rejected` (the dataset rejects the shifted range) and `range_param_not_applied` (the
  query does not apply the range: see "Changes from the review").
- Calendar: `calendar_not_found`, `calendar_forbidden`, `calendar_failed`, `calendar_column_missing`,
  `calendar_wrong_type`, `calendar_masked`, `calendar_truncated`, `calendar_not_contiguous`, and for
  rows `invalid_date`, `missing_value`, `duplicate_date`, `missing_date`, `out_of_range` (a list capped
  as in the document, 100).
- Result: `nothing_to_compare`, `against_not_numeric`, `duplicate_key`, `comparison_truncated`,
  `date_filter_not_comparable` (a shape date filter would trim the other period),
  `date_dimension_ambiguous`, `date_dimension_outside_range`, `date_dimension_other_zone`.
- Between the two queries: `dataset_changed`, `access_changed`.

A rule-requesting comparison variable can only name **one the page already names** (proposal): the URL
adds no rules or calendars, and the page's datasets are known upfront.

## The saved rules

- Table `comparison_rule` (migration 0039): workspace, workspace-unique name, the `comparison-rule` v1
  document with schema version, and `revision`.
- Routes: `GET` and `POST /api/w/[slug]/comparison-rules`; `GET`, `PATCH` and `DELETE` at
  `/comparison-rules/[ruleId]`. **All require `page.edit`** (proposal: rules belong to page builders;
  viewers do not read them, the server applies them). Each change is audited.
- **Names are immutable**: pages reference rules by name (proposal). Updates require `baseRevision` (409
  `stale_rule`) and take effect at once on published pages naming them.
- Deleting a rule used by a page's published or latest version asks confirmation. Cap: 500 per
  workspace.
- Saving a calendar rule requires its dataset published in the workspace with both columns as dates. No
  foreign key: the dataset can be deleted, leaving the rule in error.
- **The calendar is a dataset in use** (`pageDatasetsInUse` in `@mixto/core`): publish checks it
  (`broken_comparison_calendar`, locking rule and datasets `for share`), as does a dataset's "where it
  is used", adding the rule (`comparison_rule`) and the pages naming it. That pages query mirrors
  `pageComparisonRuleNames`' places in SQL; a test compares both.
- Concurrency: create locks the workspace row (`for no key update`) to count the cap; update and delete,
  the rule's; saving a calendar locks its dataset `for share`. Waits are bounded by the pool's statement
  deadline (ADR 0088).

## The entry point in the app

`runComparedQuery` (`apps/web/src/server/query-compare.ts`).

- Everything (current data, other period, calendar) comes from `runQuery` with the requester's actor.
  **The calendar may be on another connection of the same workspace** (orchestrator's decision,
  2026-11-26): the rule author names it on purpose, read with the viewer's access. Another workspace's
  does not exist (`calendar_not_found`). The other period comes from the same dataset.
- If the viewer's access hides calendar rows or columns so that it cannot be aligned, the answer is
  `calendar_forbidden`, not "missing dates".
- **Denials go to the security log** (ADR 0122). A `forbidden` returned as a notice bypasses
  `handleApi`: the entry point records it, one line per reason and request. Callers pass the log
  (`securityLog`, mandatory) and request data (`requestInfo`).
- The range is resolved once, from one instant, and fixed in both queries.
- If the two queries did not run on the same version and connection (read from `query_run`), or the
  requester's access decision differs at the end, there is no comparison. Assumption: access does not
  change and revert mid-request; if it did, the variation would mix two scopes the person had, and the
  next request is right.
- A failed comparison leaves its shape's current data, and is never replaced by another.
- **Query count.** The current data's, plus one per distinct shifted range and one per distinct
  calendar. A request admits up to 2,200 shapes (`SHAPED_RESULTS_MAX`: 200 widgets times 11 results),
  capping distinct ranges. They run one at a time under engine deadlines, and a caller who stops waiting
  cancels the rest (`signal`). The query memo lives as long as the request.
- **`request.limits` applies to all of them, calendar included** (proposal). It can only lower limits:
  what the requester will spend. A calendar truncated by it gives `calendar_truncated`, never half an
  alignment. Task 8 must not lower `maxRows` for what a widget draws: it would also truncate the shapes'
  source rows.

## Assumptions

- **The result's only date dimension is the range-filtered date.** The document does not say which it
  is. What is checkable is checked: no point after the range end and at most one before its start (the
  already-begun week or month), in both periods (for instants, per "In which zone the source cuts the
  days"). Another date (the buyer's sign-up date, range on purchase) fitting entirely within those
  limits would be shifted as the range date, pairing unrelated rows. No data is lost or changed. Closing
  it needs the document to name the date (version 2). By the same check, a query deliberately returning
  more dates than its range cannot be compared as a series.
- A non-grouping shape's measure columns are those the published version marks as measures.

## Cost, measured

`pnpm exec tsx packages/query/src/measure/compare-measure.ts America/Santiago` (100,000 rows per side,
Node 24.22.3, median of 5, development machine). "Two shapes" applies the shape to each result, done
anyway; "Compare" includes them.

| Case                              | Two shapes | Compare |
| --------------------------------- | ---------- | ------- |
| total                             | 21 ms      | 19 ms   |
| one group per row (day and store) | 120 ms     | 281 ms  |
| 200 groups, first 10 with rest    | 40 ms      | 59 ms   |
| a distinct instant per row        | 116 ms     | 589 ms  |

The machine was loaded by other jobs: proportions are more useful than figures. Parsing instants is the
costly part, so zone offsets are asked of `Intl` once per hour, not per instant. Synchronous work, like
the shape engine. Not measured above 100,000 rows.

## For the tasks that follow

- **Task 21 (editor).** The rule create/edit screen goes there: here only an API (orchestrator's
  decision, 2026-11-26). It also translates, with es and en keys, the reasons above and
  `broken_comparison_calendar`.
- **Task 8 (batch route).** It calls `runComparedQuery` with the published page: shape, `compare` with
  its path and `pageRules` (`pageComparisonRuleNames`) come from it, never the request. For permissions
  and references, datasets are `pageDatasetsInUse`. Today `runQuery` requires `query.edit`: view-only
  users cannot request any of this yet.
- **Task 26 (context for agents).** Datasets in use come from `pageDatasetsInUse`.
- **Nameless dataset uses.** Users who cannot see a use's source get it with an empty `name` (pages, ADR
  0159, and now rules), and the schema-change notice joins names as is. It does not happen today: every
  factory role with `query.edit` has `page.edit`. F4's custom roles must say "other uses" instead of an
  empty name.
- **Tasks 9 and 12 to 15.** Each `status` and reason must appear as states; `forbidden` is the
  no-permission one. `comparisonOnly` are gaps in the current series.
- **Task 17 (toggle).** With document v1, a toggle only offers rules the page already names in a widget
  or default value. Offering several needs the variable's options list in the document.
- **Authors of `timestamptz` datasets** wanting series comparisons cut days in the workspace zone.
  Having the engine pass that zone to the query, instead of handwriting it, is a possible improvement.
- **Version 2 of the document.** Name a comparison's date dimension.
- A total against a calendar with skipped partners would need shapes able to filter by a date list
  before grouping.

## Changes from the review

Reviewed by: Opus 5.5, high (2026-11-26).

### A range that does not reach the source gave a false 0 % (serious, of the phase)

The comparison requested the other period by changing the range parameter, but nothing proved the value
reached the query. If not, both queries are identical and variation is `0`, `status: "ok"`: a silent
false number. Provoked with two mock sales datasets, March total against February (257 against 257):

1. the query declares the range but does not use it (only names it in a comment);
2. the query names it in an optional `[[ ... ]]` block with another, empty parameter: the whole block
   drops, range included.

**Fix.** Verified on the actual compilation (connection or store dialect, blocks resolved with values),
not by reading text separately:

- `prepareQuery` (`packages/query/src/compile.ts`) returns `applied`: the parameters that entered the
  final text, decided by the same pass that writes it.
- `runQuery` (`apps/web/src/server/query-run.ts`) admits `requireParameters`, for server-internal
  callers only: the query route rejects it (strict body, tested). If any did not enter,
  `validation_failed` with `parameter_not_applied`, **before** the cache key: the cached result is not
  served either (tested with warm cache).
- `runComparedQuery` requires it in the other-period query and reports `range_param_not_applied`, with
  `compare`'s path. Current data still arrives.

Like this ADR's other reasons, `range_param_not_applied` has no es or en text yet: no screen shows
comparisons. The task drawing them translates them (9, 12 to 15 and 21).

Assumption: a range value entering the text filters. A query naming it without filtering on it
(`select {{periodo.from}} as desde, ...`) passes the guard; text reading cannot tell.

### The first open one: another date that fits in the range

**(a) The v1 document cannot refuse it.** Refusing "when it cannot be proved to be the range's date"
needs something naming that date, and nothing does: the dataset's `date_range` parameter declares name,
default and `maxDays`; the page's `date_range` variable, name and default; the query text knows which
parameters it uses, not which result column is the filtered date. So "cannot be proved" is always true,
and refusing would refuse every series. The guard above does not close it: it proves the range reaches
the source, not which column it filters (the purchase) nor that it is the grouped one (the sign-up).
"Assumptions" still holds.

**(b) What closes it (proposal for the team: changes an approved contract).** Have the dataset say which
result column carries the range date:

- **Field:** in the dataset definition, the `date_range` parameter adds `column: string | null`, the
  result column carrying the range-filtered date (or a derived bucket: week, month). It goes in the
  dataset, not the page, since the query author knows it and all pages inherit it.
- **Conversion:** the new definition version sets `column: null` on each existing `date_range`. With
  `null`, a date-dimension shape is not compared (`date_dimension_unproven`, with path); totals are,
  since this review's guard already proves the range arrives. With a name, the date dimension must be
  that column. Publishing a version checks the column exists and is `date` or `datetime`.
- The alternative, `compare.dateField` in page document v2, leaves it to each page, repeated per page.

### The second open one: a source that cuts the days in another zone

A source defect, not the comparison's: the query filters by UTC day (the connector session is UTC) while
the series is read in the workspace zone. When the source brings adjacent-day hours, the comparison says
so (`date_dimension_other_zone`, with path). With nothing at the edges it goes unnoticed: with a clock
change between periods, an edge hour is `no_comparison`, meaning "no data" although the source has it in
another window. It never wrongly pairs or gives a false number. No user-visible text yet (no screen
draws comparisons). The right fix is in the query: cut days with `{{workspace.timezone}}`.

### The cost

The "Cost, measured" table reproduces with the same harness (Node 24.22.3, load 9 to 11): 18, 283, 55
and 592 ms in "Compare".

Source queries were counted with a temporary entry-point test against real Postgres, not kept in the
repository: 40 shapes with 1 to 40 day shifts made 41 queries, one at a time, in 640 ms over a nine-row
table. One more per distinct range (memo keyed by `[parámetro, desde, hasta]`), with no cap of its own
beyond `SHAPED_RESULTS_MAX`, so a request can make 2,201 queries. Duration is bounded only by per-query
deadlines (up to 2,201 times the connection deadline) and the caller's signal. It does not hang, but
nothing in the comparison protects the source. Left as a minor finding: a per-request cap on distinct
ranges, with its reason on each shape over it.

## On merging task 11 (format function, ADR 0164)

The single-format rule (`scripts/check-format.mjs`) merged after this task and went red on
`compare-times.ts`, which uses `Intl.DateTimeFormat` to read a zone offset, not write text. ADR 0164
lists that use (`query`'s zone arithmetic) among declarable exceptions, so it was declared. Not closed:
four files now read the zone each their own way (`dates.ts`, `cache-expiry.ts`, `query-run-prune.ts` and
this one). A single `@mixto/core` reader goes in another change, deleting the four exceptions.

## Note of 26-Nov-2026: the date of the range (ADR 0176)

The review's first open item was closed with proposal (b): the dataset definition moved to version 3 and
its `date_range` parameter says `column`. With `null`, a date-dimension shape is refused with
`date_dimension_unproven`; with a name, the dimension must be that column (`date_dimension_not_range`).
"The result's only date dimension is the range-filtered date" is no longer assumed: the dataset states
it. Details in ADR 0176.

## Note of 2026-11-27: the rule that arrives through the address (task 10, ADR 0178)

A variable value naming a rule the page does not name no longer reaches the engine from URL, preference
or data request: `parseVariableValue` rejects it, the variable takes the page's value and, if from the
URL, this is stated. `rule_not_in_page` remains in the engine for callers with other values.

## Note of 2026-11-27 (ADR 0177, fix)

Since ADR 0177, publishing a page also runs `pickRangeParam` and `comparePeriod` without rows over the
published dataset version's columns and parameters: `range_param_missing`, `range_param_ambiguous`,
`date_filter_not_comparable` and the three column `date_dimension_*` reasons no longer reach viewers of
a freshly published page. Other reasons still surface only on viewing.

## Note of 27-Nov-2026: the zone reader of core (ADR 0187)

`compare-times.ts` no longer builds its own `Intl.DateTimeFormat`: it reads the zone via `@mixto/core`'s
`zoneClock` in series form, asking offsets at each hour's edges and remembering them while the reader
lives, as before. 0001-01-01 or 9999-12-31 instants falling inside the calendar in the zone are now
read; before they gave `date_out_of_range` for asking the previous day. "A distinct instant per row"
cost stayed equal or lower, also on a shuffled series of over 10,000 hours (ADR 0187, "How it is
checked" and "Changes from the review").
