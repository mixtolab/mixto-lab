# 0176. The dataset says which date the range filters

Phase and task: Fix

Date: 2026-11-26. Status: accepted, reviewed. Fix (serious one of the phase, from the own
review of task 7). What is marked as a proposal was not asked for by the issue.

## Context

The period comparison (ADR 0162) shifts the date dimension of the shape as if it were the
date the range filters. Nothing proved it: if the range filters the purchase date and the shape groups
by the sign-up date of the buyer, and the sign-ups fall inside each range, the comparison
paired the sign-up of March 2 with the sign-up of February 2 and showed a false variation, without
notice. With the v2 definition it could not be denied: neither the `date_range` parameter, nor the page
variable, nor the query text says which column the range filters (ADR 0162, "The first
open one").

## Decision

**1. `dataset-definition` moves to version 3.** The `date_range` parameter adds
`column: string | null`: the name of the column of the result that brings the date the range
filters, or the bucket that comes out of it (the week, the month). It goes in the dataset, not in the page: whoever
writes the query knows it and all pages inherit it. The other parameter types and the
columns do not change.

**2. The conversion from 2 to 3 puts `column: null` on each range.** It does not guess by the type or
by the name: guessing is just what this change comes not to do. 1 goes through 2 and reaches 3.
The frozen copies (`packages/core/schemas/dataset-definition.v3.json`) and the pairs of
examples (`packages/core/fixtures/dataset-definition/v3-*.json`) are demanded by the version rule
(ADR 0005); there is a new one with the column chosen (`v3-range-column.json`).

**3. What the period comparison compares** (`assertRangeColumn` in
`packages/query/src/compare.ts`):

| The shape                                  | `column: null`             | `column: "x"`                          |
| ------------------------------------------ | -------------------------- | -------------------------------------- |
| Without a date dimension (a total, groups) | Compares                   | Compares                               |
| With a date dimension `x`                  | `date_dimension_unproven`  | Compares (and the date check follows)  |
| With a date dimension `y`                  | `date_dimension_unproven`  | `date_dimension_not_range`             |
| With two date dimensions                   | `date_dimension_ambiguous` | `date_dimension_ambiguous` (as before) |

The two new reasons go with the path of `compare`, like the others of ADR 0162:
`date_dimension_unproven` with `{ name }`; `date_dimension_not_range` with `{ name, column }`. A
total is indeed compared with `null`: the guard of `range_param_not_applied` already proves that the range reaches
the source, and a total shifts no date. The comparison against another measure of the same
result shifts nothing and does not look at the column. The check that the dates fall in the range
(`assertDatesOfRange`) stays: it proves that the query really filters by that column.

**4. The engine reads the parameter without the column** (proposal). `queryParameterSchema` (type
`QueryParameter`) is the parameter of versions 1 and 2, the one the engine needs to resolve
values and compile. `datasetParameterSchema` (type `DatasetParameter`) is that of the v3 definition.
`queryParameterOf` removes the column, and `runQuery` removes it on resolving a dataset. That way the
saved shapes that carry parameters (the long query, `query_job`, stays at its version 4) do not change, nor
the body of a loose query, and no other conversion was needed. `checkQueryParameters` is the
parameter check the engine runs; `checkDatasetDefinition` calls it and adds the column.

**5. Saving a version checks the column** (`checkDatasetDefinition`): it has to be a single
time among the measured columns and be `date` or `datetime`. If not, `range_column_missing`,
`range_column_ambiguous` or `range_column_not_date` on `parameters[i].column`. Without a measured result
it is also `range_column_missing` (proposal): there is nowhere to choose it from. The draft is saved all the same
with the problem in sight, like the others of the definition.

**6. The dataset screen lets it be chosen.** In the parameters tab, each range has "Columna
con la fecha que filtra el rango", with the dates of the last measured result and "Sin elegir". If the
chosen one is no longer in the result, it stays in the list and its problem comes out next to the parameter. The
comparison between versions names the change ("la columna de la fecha"). Texts in es and en.

## What is assumed

- **The name of the column of the shape is that of the column of the result.** Today the shape does not
  rename grouping columns or take dates out of a calculation (all calculated ones are numbers).
  If one day the shape groups by a calculated bucket (`mes de fecha_compra`), that column will have another
  name and the comparison will deny it with `date_dimension_not_range`: it denies too much, it never pairs
  wrong.
- **Whoever chooses the column tells the truth.** If they choose `fecha_alta` for a range that filters the
  purchase, the comparison by sign-up passes this guard. The check of dates in the range keeps
  looking at it, with the same limit it had (ADR 0162, "Assumptions"). What is closed is the case in which
  nobody said it.
- **A published version whose query changes columns** keeps the column it named. If the
  column goes from the result, no date dimension fits and the series is denied; the totals
  keep being compared. No data is lost or changed.

## What was not chosen

- **`compare.dateField` in the v2 page document.** It leaves the answer to each page and repeats it
  in each one; whoever builds the page does not know which column the query filters by.
- **Filling the column in the conversion when the result brings a single date.** It is the assumption
  the issue closes: with a single date that is not that of the range (the sign-up, with the purchase outside the
  result), it would give the false number of before.
- **Raising the long query to a version 5** to keep the column. The engine does not use it; keeping it
  asked for another conversion without gain.

## For the tasks that follow

- **The `duration` format per column (ADR 0164)** goes in version 4 of `dataset-definition`, with its
  conversion from 3. It is not added to 3.
- **Tasks 9, 12 to 15 and 21.** `date_dimension_unproven` and `date_dimension_not_range` do not yet
  have a text seen by whoever views a page, like the other reasons of ADR 0162. That of
  `date_dimension_unproven` has to say where it is fixed: in the dataset, choosing the column.
- **A total against a calendar with skipped pairs** (today `calendar_not_contiguous`, ADR 0162)
  could filter the source rows by the range column even if the shape does not group by it:
  now it is known which it is.
- **Two date dimensions** (today `date_dimension_ambiguous`) could be compared shifting only
  that of the range and pairing the other by equality. It was not done: the issue did not ask for it.
- **Task 26 (context for agents).** The range column is part of what an agent needs
  to propose a comparison.

## Changes from the review

Own review (26-Nov-2026). Nothing serious: the code does not change.

- **What was checked.** The conversion from 2 to 3 with all parameter types, with and without
  a range and with two ranges: everything opens, saves the same again and only adds `column: null`. The
  comparison with the column at `null`, with another name, with other capitals, without a shape (the date
  in a slot), with a text group beside it, with the maximum of a date as a measure and with the
  date marked as a measure in the dataset: no series is paired by a date that is not the
  column it names. A name in other capitals is another column: the shape looks for the exact name. The
  totals keep being compared. If `assertRangeColumn` is removed, 2 of 58 tests of
  `compare.test.ts` give red, as the PR says.
- **In the app**, with `verify-mixto`: the column is chosen in es and en, on desktop and phone;
  without measuring it only offers "Sin elegir"; a column the query stops bringing comes out as a problem
  and does not let the version be saved while the measured result is on screen.
- **Left open (minor).** The measured columns live on screen until the
  draft is saved. If the new query is executed and one leaves without saving, the draft is left with the new
  query and the columns of before; on coming back, saving the version passes the column check against
  those old columns and the version names a column its query no longer brings. The comparison
  denies the series (`date_dimension_not_range`): it denies too much, it never pairs wrong. The cause is that the
  measured columns do not say from which text they came; it is not of this fix.
- **The 5 s deadlines the builder saw are not of this change.** Neither `compare-dates.ts`,
  `dates.ts` nor `packages/platform` change in this PR. Alone, «toda pareja cae dentro del rango»
  takes 340 ms and «el que calcula con `keep` en falso» 45 ms, with the machine loaded.
