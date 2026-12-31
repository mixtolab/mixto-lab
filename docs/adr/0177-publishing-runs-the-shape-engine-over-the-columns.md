# 0177. Publishing runs the shape engine over the columns of the dataset

Phase and task: Fix

Date: 2026-11-26. Status: accepted, reviewed. Fix. What is marked as a proposal was not
asked for by the issue.

## Context

"Solid document" asks that no page that cannot be seen be published. `validatePage` does not
know the columns (ADR 0163) and the check on publishing (ADR 0159) only looked that they existed and,
through the slot, their type. Four classes were left that the shape engine (ADR 0160) rejects and that
were published: incompatible values in a filter, the same field asked with two types, a calculated one
with the name of a column, and the type of a column that does not serve a measure, a calculated one or the
order. Besides, the check computed on its own the type that comes out of a shape (`outputType`), and
it did not say the same as the engine: it gave `decimal` to a ratio and to a share, which the engine
delivers as `float`.

## What was decided

**1. The check has no type rules: the engine runs.** `apps/web/src/server/page-shape-check.ts`
runs `shapeResult` over the columns of the published version of the dataset, without rows, with the language
and the zone of the workspace. What the engine rejects is not published. `outputType` was deleted: the types the
slots look at (`wrong_column_type`) are the columns the engine delivers. It reads no data and cannot:
it only imports `core` and `query`, and `connection-boundary.test.ts` checks it on adding it to
those that call `shapeResult`.

A shape with a column that is missing, that comes repeated or that is not measured is not run: it already has
its problem (`unknown_column`, `ambiguous_column`, `dataset_not_measured`) and the engine would say the
same again. Its type problems come out on fixing the column.

**2. The check puts the path.** The engine stops at the first problem and does not say where it is.
When it rejects, the check runs the shape by parts: each filter alone, each measure alone, the
calculated ones one more at a time and each order alone. If the whole shape fails and no part explains it,
`shape_not_applicable` comes out on the shape, with `params.problem`. **Publishing is never left green with the
engine red.** All the filters, measures or orders that fail come out; of the calculated ones, the
first, because the following ones may depend on it. The engine was not touched.

| New reason                                                                        | What it says                                                                                                      | Path, under `…/shape`                                                                 |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `wrong_type`                                                                      | The type of the column does not serve the operation                                                               | `filters/<i>/value`, `measures/<i>/field`, `calculated/<i>/…`, `sort/<j>/field`       |
| `invalid_value`                                                                   | The value of a filter is not of the type of its column                                                            | `filters/<i>/value`                                                                   |
| `duplicate_field`                                                                 | The shape would deliver two fields with the same name                                                             | `calculated/<i>/name`                                                                 |
| `shape_not_applicable`                                                            | The engine rejects and it could not be located                                                                    | the shape                                                                             |
| `against_not_numeric`                                                             | The column it is compared against is not a number                                                                 | `…/compare/against/field`                                                             |
| `nothing_to_compare`                                                              | No other numeric measure is left to compare                                                                       | `…/compare`                                                                           |
| `range_param_missing`, `range_param_ambiguous`                                    | Against another period: the dataset has no date range, or has several and does not say which                      | `…/compare`                                                                           |
| `date_filter_not_comparable`                                                      | Against another period: a filter on a date would trim the other period                                            | `…/compare`                                                                           |
| `date_dimension_ambiguous`, `date_dimension_unproven`, `date_dimension_not_range` | Against another period: the date it groups by is not, or it is not known whether it is, the one the range filters | `…/compare`                                                                           |
| `no_common_value`                                                                 | A variable filters columns with no value in common                                                                | `filters/<i>/value` of the first filter that does not admit that of the previous ones |
| `review_incomplete`                                                               | The check did not end within its caps, or on saving the group could not check                                     | `/widgets`                                                                            |

`params.name` is the field; in a filter there go besides `actual` (the type of the column) and `variable`.
The names are those of the engine, as in ADR 0163. The `REASONS` table forces classifying a
new problem of the engine: without that it does not compile.

**3. Field variables** are tried with each candidate: the person can choose any. They are not
crossed among themselves, because the engine checks each chosen field on its own.

**4. A filter by a variable is rejected if no value of its type serves** (proposal). The value
arrives on viewing. The check tries with a short list of values of each variable type and asks
the engine: if any passes, the filter holds. That way a boolean variable on a decimal
column, or any variable on a `json` column, is not published; a text one on a number
or a date, yes. Without choosing, that filter is not applied and the page would be seen, but the filter could never
serve.

**With a written default value that one is tried** (proposal): it is the one seen by whoever opens the page.
It holds for text, choice, number, yes or no, granularity and list. Date ones are relative and are
tried with any date.

**5. An invented row, only for `datetime`.** A `datetime` arrives as an instant (with `Z`) or as a
clock time, and the engine only tells them apart on reading a row (`invalid_value`). Without rows,
`gte "…T00:00:00Z"` plus `lt "…T00:00:00"` on the same field was published. That is why each filter
on a `datetime` is run besides with a row of each form, and the filters of one same
column have to admit one same form on the whole page: in any widget or result, and by the id
of the dataset, not by its alias (review). Who decides whether a filter admits a row is still the engine.

**6. The comparison against another measure.** If a shape compares so, the check runs besides
`compareMeasure`, also without rows, with each candidate of the field variables and with what
travels besides the slots (the chosen point and the options, ADR 0160): the comparison counts as a
measure each column that travels, so without that it would reject a page that is seen. The comparison
**against another period** is not checked so: see "What remains unchecked".

**7. One variable, one value.** A variable is a single one on the whole page. Each filter that uses it
says which test values its column admits, and some value admitted by all has to be left, be they of
the same widget or of two. The list of values depends only on the variable; that is why the test lists
have two elements, which is what `between` asks for and `in` admits. `visibleWhen` is not looked at: two
widgets that are never seen at once with columns with no value in common are not published either, because the
variable keeps its value on passing from one to the other.

**8. The check runs in the thread group of the shapes** (ADR 0175). The data of each widget is
checked with `ShapeRunner.review`: the same threads as the shapes, the same sharing by person (in the
name of whoever saves or publishes), a part per widget with a turn between one and another, the deadline of each
part (`SHAPE_STEP_MS`, 30 s), the total deadline of the request (`SHAPE_DEADLINE_MS`, 60 s), the wait for the
first turn (`SHAPE_WAIT_MS`, 15 s) and the caps of the queue. To the thread go the page, what the database
says of what it names and the slots of each type: **no row**. In the process stay
`validatePage`, `validatePageWidgets`, reading the database, what does not look at data (`checkPageOutline`) and the
final crossing.

- **A check that does not end does not count.** Past a cap (`time`, `memory` or `rows`),
  `review_incomplete` comes out and the page is not publishable. Saving saves it all the same, like any page
  with something pending.
- **If there is no room** (full queue, 15 s without a thread, full row memory) **or the thread does not start**,
  creating and saving save all the same, with `review_incomplete` and `params: { limit: "unavailable", cause }`
  (`cause` is the reason of the group, or `shape_worker_failed`): saving is not denied for lack of
  resources (ADR 0159, point 2). Validating and publishing answer `rate_limited` with the reason of the group,
  or `internal`; they change nothing and are retried. Publishing always checks again: what was saved so
  is published when the group can check it. Round 3 (proposal): that validating answer the error and
  not `review_incomplete`, because it is a question that can be repeated.
- **Cutting the request cuts the check** (ADR 0175). The four routes pass it `request.signal`;
  whoever leaves releases their place in the group, the call ends in `cancelled` and saves or publishes
  nothing. A cut never becomes `review_incomplete`.
- **It weighs in `SHAPE_ROWS_MB`** what copying its job to the thread takes up (`v8.serialize`), together with
  the rows of the data requests.

**9. The check runs without a transaction or locks.** Waiting for a thread inside a transaction
would have the rows of the page and of its datasets taken for up to more than a minute. Creating and saving
check before their transaction: what the check says is a warning. Publishing checks before and,
inside the transaction, with the page, its rules and its datasets taken, **reads again what
the page names and only publishes if it is exactly what it checked**. The version is immutable and the
widget types are those of the process, so with the same facts the check gives the same. If it
changed, it checks again, up to `PUBLISH_REVIEW_ATTEMPTS` (3) times; after that it answers 409
`page_references_changed` without changing anything. Groups and destination pages are not taken with a
lock, as before.

## The test that ties the check to the engine

`apps/web/src/server/page-shape-check.test.ts`. The shapes come out of the closed lists of `core`:
a column of each type of `DATASET_COLUMN_TYPES`, each aggregation, each calculated and filter
operation, and each type of variable a filter admits. For each one `validatePage` accepts,
it asserts that **the check marks it if and only if the engine rejects it with rows**, that no rejection
is left unlocated and that each one comes out with a path of the table. The engine is run there with rows of
each type (a dataset with instants and another with clock times) and with its own values for the
variables, different from those of the check.

**Which new rule gives red and which not.** A type rule the engine sees without rows the
check inherits alone: the test stays green and it is fine, because publishing already knows it. Those it
cannot inherit give red: one that only fires with rows, one the check does not know how to locate, and a
new `ShapeProblem`, which does not compile. The mutations are in the log.

## What is assumed, and what happens if it fails

Except where it says otherwise, what fails is a published page with a widget that shows its error
on viewing it. Nothing saved is lost or changed.

- **That a rule that only fires with rows is noticed in the rows of the test.** They are few and fixed
  (with the extremes of each sortable type). One that depends on a value that is not there is not noticed.
- **That the list of test values of the variables is enough.** If a form of value is missing, the
  error goes the other way: publishing a filter a value would indeed make serve is rejected. The test looks
  for it with its own list, for each column type.
- **That the dataset does not change after publishing.** A new version of the dataset can change a
  type (ADR 0159, "Task 8"): the data route answers it.
- **That the platform has threads.** Without them, publishing a page with data widgets fails with
  `internal`, like the shapes (ADR 0175). Nothing is published without checking.
- **That the bundler takes the thread to the built app.** See "The built app".

## Cost, measured

The check runs on validating, on saving and on publishing. Figures of
`pnpm exec tsx apps/web/src/server/measure/page-review-measure.ts` (median of 5 runs, Node
24.22.3, development machine of 12 cores, with load from other jobs: `sysctl -n vm.loadavg`
gave 2 in the last minute and 9 in the last 15). 1,000 columns is the cap of a dataset. "Total"
is the whole check; "in the process", what of it stays in the thread of the process (what does not look at
data, weighing the job, the two copies between threads and the final crossing). It does not include `validatePage`,
`validatePageWidgets` or the reads of the database, which were already there.

| Page, with 1,000 columns                                 | Total    | In the process |
| -------------------------------------------------------- | -------- | -------------- |
| Ordinary: 20 widgets with a sum                          | 2 ms     | 1 ms           |
| 200 widgets with 11 simple shapes (2,200)                | 299 ms   | 4 ms           |
| 2,200 shapes sorted by a field variable of 50            | 5,942 ms | 5 ms           |
| 220 shapes with 50 filters by text variable (`datetime`) | 1,792 ms | 24 ms          |
| 220 shapes that fail at calculated 50                    | 697 ms   | 6 ms           |
| 220 shapes that fail at order 10, after 49 calculated    | 853 ms   | 7 ms           |

A page that compares against another period (round 3) adds for each candidate of the field
variables a run of `pickRangeParam` and `comparePeriod` without rows. Its cost was measured by the review: see
"Changes from the review".

The worst case measured, 6 s, runs in a thread of the group: the process keeps serving, and whoever asks for
data of another person receives the thread between one widget and another (after `SHAPE_SLICE_MS`, 1 s).
Meanwhile it takes up one of the threads of the size. The startup of a thread is not in the figures. Other
combinations were not measured. Each filter is tried against its column alone; a filter by
variable is tried with all the test values of its type, because it is necessary to know which
ones it admits.

## The built app

The page routes are the first that start a thread of the group. The walks run on the
`standalone` output, the one that is deployed (`apps/web/e2e/serve.ts`), and those of the viewer publish a
page with data widgets: `~/.mixto/e2e-con-turno.sh visor.spec.ts visor-telefono.spec.ts`, on
a build with `MIXTO_BUILD_TEST_WIDGETS=1`, gave 8 of 8. It was not tried on a real serverless
provider.

## What remains unchecked

Since round 3, the comparison **against another period** (`previous_period`, `previous_year`, a
shift, a rule or a comparison variable) also runs its engine without rows:
`pickRangeParam` chooses the range with the parameters of the published version and `comparePeriod` is run
with both sides empty and a test plan (`PROBE_RANGE`). That way the seven column rules
of the table come out. Two proposals the plan did not fix: a comparison variable counts as chosen
(every value of it is another period), and a filter by a variable on a date counts with a chosen
value, as whoever views would do it, so it is not published.

What is left unchecked because it depends on the rows, on what the viewer chooses or on the source:
`range_not_chosen` (the range without a value on viewing), `range_param_not_applied` (the query does not apply the
range), `comparison_range_rejected` (the source does not admit the shifted range),
`date_dimension_outside_range` and `date_dimension_other_zone` (the dates that arrive),
`duplicate_key`, `comparison_truncated` and `calendar_not_contiguous` (the calendar of the rule skips
dates). When one fails, the widget shows its current data and the error of the comparison (ADR
0162).

## What remains open

Nothing of what this change brought: the two defects of the first pass (saving depended on the group
and cutting did not cut the thread) were fixed in round 3, with their test.

## For the tasks that follow

- **Task 8 (data route), `keep`.** On viewing, what travels besides the slots is built with the
  same rule the check uses (`widgetFields` and `outputNames` in `page-references.ts`). If it is
  built another way, the comparison can say one thing on publishing and another on viewing.
- **Whoever changes the shape engine** runs `page-shape-check.test.ts`. A new rejection that can
  happen in a part of the shape that today is not isolated (`groupBy`, `limit`) comes out unlocated and the
  test marks it: its step is added in `locate`.
- **A new variable type** does not compile until it has its test values (`variableCandidates`).
- **Task 8 (data route).** On resolving the variables, a value that does not serve its column is still
  `invalid_value` of the engine: the check only ensures that some value serves.
- **Task 22 and F3.** The new reasons, and `page_references_changed`, ask for their es and en key, like the others of
  `PAGE_REFERENCE_REASONS`.

## Changes from the review (2026-11-27)

Reviewed by: Opus, high effort.

- **The row form of a `datetime` is crossed on the whole page.** The check asked for one same
  form (instant or clock time) only from the filters of one same result. Two widgets on the
  same dataset, one with `gte "…T10:00:00Z"` and another with `gte "…T10:00:00"`, were published, and with
  any row of the dataset one of the two showed `invalid_value`: it is case 2 of another change ("the
  same field with incompatible types") split into two places. Now `checkShape` delivers the
  filters on a `datetime` with the forms they admit (`rowForms`), `checkData` adds to them the id of the
  dataset and `assembleReferences` crosses them (`rowFormProblems`), like the variables with
  `no_common_value`: the problem is `invalid_value` on the first filter that does not admit what the
  previous ones admit. It holds between widgets, between two aliases of the same dataset, between the
  main result and an extra one, and with a filter by variable of a written value. Two different datasets are not
  crossed: each one delivers its form.
- **The test that ties adds pages with two readers** (`page-shape-check.test.ts`, «en toda la
  página, una columna `datetime` entrega una sola forma de fila»): publishing marks the page if and
  only if the engine, with the rows of one same dataset, rejects some result. Without the fix, 2
  tests red.
- **The cost of checking against another period, measured.** With 1,000 columns, a date range and
  `previous_period`. Figures of
  `pnpm exec tsx apps/web/src/server/measure/page-review-period-measure.ts pesado` (and `plano`,
  `liviano`), one run in the turn with `vm.loadavg` at 2.4; another, with 5.2, gave the same with a 5%
  difference.

  `pesado`: each result with 50 filters by variable, 50 measures, 50 calculated ones and 10 orders by
  a field variable of 50, grouping by the date of the range.
  `plano`: the same without grouping or measuring. `liviano`: only the order by the variable and the comparison.

  | Page                                                 | Total     | The longest part |
  | ---------------------------------------------------- | --------- | ---------------- |
  | 1 heavy widget and 10 extra                          | 228 ms    | 210 ms           |
  | Heavy widgets up to the cap of 1 MiB (11)            | 2,229 ms  | 210 ms           |
  | The same without grouping or measuring (15 widgets)  | 3,385 ms  | 211 ms           |
  | 200 widgets and 10 extra, sorted by a variable of 50 | 18,783 ms | 90 ms            |

  It fits in the caps: the longest part stays far from the 30 s (and from the 15 s of waiting for the first
  turn of another person), and the total, at a third of the 60 s. The last case is three times the worst
  without comparing (5.9 s): with several people asking for threads at once, its clock time grows with the
  turns it yields, and can pass the 60 s; then it saves with `review_incomplete` and does not publish until
  there is room.
