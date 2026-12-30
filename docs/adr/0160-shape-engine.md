# 0160. The shape engine over cached results

Phase and task: F2 · 6

Date: 2026-11-26. Status: accepted, reviewed. F2 task 6. Anything marked as a proposal was not
requested.

## Context

The F2 rationale ("Data binding") requires shapes computed server side over the F1-cached result: one
dataset feeds many widgets with one source query. The page document (ADR 0151) already names shapes,
with a closed operation list and no SQL or formulas. Missing: what each does.

## What was decided

**1. Two pieces.**

- The engine, `shapeResult` in `packages/query/src/shape.ts` (values in `shape-values.ts`), is pure:
  takes columns, rows, a truncation flag, the shape and context. Reads nothing, mutates nothing it
  receives, adds no dependencies.
- The entry point, `runShapedQuery` in `apps/web/src/server/query-shape.ts`, runs the published dataset
  via `runQuery` (origin `page`) and applies each shape to that one result.

**2. Isolation belongs to the path, not the engine.** The entry point builds no keys, reads no cache,
takes no result or key from callers and saves no shapes. Each request's data is what `runQuery` gave the
requester, under their permission, access decision and the ADR 0041 key (workspace, connection,
connection state, dataset, version and decision). Zone and language are read from the workspace row
after `runQuery`.

**3. The order.** Filters; group and aggregate; calculated fields not using running totals; sort; limit
and rest; running totals and derivatives; finally only columns used by slots, `compare.measure` and
`keep` are delivered (proposal: "only what each widget draws travels to the browser").

**4. Filters.**

- Null matches no comparison, not even `ne` or `not_in`, as in SQL. That is what `is_null` and
  `not_null` are for.
- `between` is inclusive. Reversed, it yields nothing.
- A plain date against a `datetime` compares whole days: "up to the 31st" includes all the 31st. An
  instant (with `Z`) falls on its day in the workspace zone; a clock time, on its own. A full date-time
  compares by time, and instants are not compared with clock times (`invalid_value`).
- Text equality is exact. `gt` and `lt` use the workspace language.
- An unchosen variable (`null`, and as a proposal empty text or list, `visibleWhen`'s "empty") does not
  filter. A missing variable is `unknown_variable`: never one filter fewer.
- A variable-supplied `in`/`not_in` list admits up to 10,000 values (`SHAPE_LIST_MAX`, proposal).

**5. Exact numbers.** `integer` and `decimal` are summed as scaled big integers, never JavaScript
numbers.

| Operation                               | Output type                                                                                                 |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `sum`                                   | The column's. An `integer` not exactly representable travels as text                                        |
| `avg`                                   | `decimal` (or `float` from `float`): up to 12 more decimals than the column, half away from zero (proposal) |
| `count`, `count_distinct`, `count_rows` | `integer`                                                                                                   |
| `min`, `max`                            | The column's: any ordered type (`json` and `binary` have none)                                              |
| `ratio`, `share`                        | `float`. Between exact values it divides once, over the integers: `0.3 / 0.1` gives 3                       |
| `cumulative`                            | Its field's                                                                                                 |

`float` uses compensated (Neumaier) summation. With zero or null divisor, `ratio` and `share` are null.
As in SQL, sum, average, min and max of nothing are null, counts zero. Without `groupBy`, a rowless
total is one row; with `groupBy`, none. Null is a group. For grouping and distinct counts, `1.5` equals
`1.50`, as do JSONs differing only in key order. Text is not normalized.

**6. Non-additive measures.** A field's total is the measure over all rows passing the filter, never the
sum of output rows. Hence:

- `share`: value over that pre-limit total. With distinct counts or averages shares do not sum to 1. A
  ratio's total is the ratio of totals, a running total's is its field's total: `share` of a running
  total is the Pareto curve.
- The rest row: each measure is computed from the result rows of the excluded groups. Its grouping
  columns are `null`, and `restRow` identifies it (a real group can also be `null`). The screen names
  it. Without measures there is no row.
- `cumulative`, by contrast is what it says: the running sum of final rows. Over averages or distinct
  counts it adds those numbers.

**7. Sort.** Nulls go last both directions (proposal). Text sorts by workspace language, code points
breaking ties. `datetime` sorts by time: as text, `…00.5Z` would precede `…00Z`. With groups, ties break
by grouping columns ascending (proposal), so top N does not depend on source order. Without groups, ties
keep arrival order. Without `sort`, result order is kept and `limit` takes the first ones.

**8. What is not computed.** Each case errors with its reason (`validation_failed`,
`details.reason = "shape_not_applicable"` and `details.problem`), without data values:

| `problem`             | When                                                                                               |
| --------------------- | -------------------------------------------------------------------------------------------------- |
| `unknown_field`       | The field is absent. A hidden column gives the same as a nonexistent one                           |
| `ambiguous_field`     | The result has two columns with that name and the shape names it                                   |
| `duplicate_field`     | The output would have two fields of the same name                                                  |
| `wrong_type`          | `sum` on text, sort or comparison filter on `json`, etc.                                           |
| `field_masked`        | A filter on a column emptied by permissions: it would give zero rows and a false total             |
| `unknown_variable`    | A variable the shape names is missing                                                              |
| `invalid_value`       | A filter or variable value of the wrong type, or the metric selector requesting an unoffered field |
| `rest_needs_measures` | `limit.rest` without `groupBy` or `measures`                                                       |
| `sort_by_cumulative`  | `sort` by a running total or derivative: running totals depend on order                            |
| `truncated_input`     | The result is truncated and the shape groups, aggregates, sorts, limits or computes a share        |

- **Truncation.** Totals, sorts or top N over partial rows look complete but are not, so are not
  computed (proposal). Filters, ratios and unsorted running totals are, with `truncated: true` on the
  output.
- **Permission-emptied columns** (ADR 0032). Every measure or calculated field derived from one arrives
  null with `masked`, `count` too: "0" would be false data.
- **Metric selector.** The engine receives the choice and the variable's candidates and admits only
  candidates, so a URL cannot put another result column in a slot.
- In the entry point, a failing shape does not deprive the others of data. Other errors propagate.

**9. Caps and waits.**

- A request admits up to `SHAPED_RESULTS_MAX` shapes (`PAGE_MAX_WIDGETS` times 1 plus
  `PAGE_MAX_EXTRA_RESULTS`: 2,200).
- The engine is synchronous and waits for nothing. It is bounded by result rows, which the query engine
  truncates at `QUERY_MAX_ROWS` and `QUERY_MAX_RESULT_MB`, and by the operations the schema allows (50
  filters, 10 groupings, 50 measures, 50 calculated fields, 10 sorts).
- Between shapes the entry point yields and checks the requester's signal: if they stopped waiting, the
  rest are not computed. A started shape is not interrupted.
- No shape cache or in-memory list outlives the request. Per-column parsed-number and per-instant day
  memos live as long as a shape, at most one entry per row.

## Cost, measured

`pnpm exec tsx packages/query/src/measure/shape-measure.ts Etc/GMT+3` (100,000 rows and 8 columns, the
factory row cap; 8.8 MiB in JSON; Node 24.22.3, on the development machine). Median of 5 runs. The last
column adds `1000000` to the command.

| Case                                 | 100,000 rows | 1,000,000 rows |
| ------------------------------------ | ------------ | -------------- |
| No shape (column picking only)       | 11 ms        | 154 ms         |
| Total: sum, average, distinct        | 17 ms        | 204 ms         |
| 200 groups, sort, first 10 with rest | 50 ms        | 669 ms         |
| One group per row, ratio and sort    | 169 ms       | 2,279 ms       |
| Sort by two texts                    | 138 ms       | 2,185 ms       |
| Day filter over instants             | 271 ms       | 2,934 ms       |
| 50 all-pass decimal filters          | 522 ms       | 5,258 ms       |
| 50 decimal sums over 200 groups      | 66 ms        | 787 ms         |
| 50 text distinct counts              | 311 ms       | 2,976 ms       |

The worst case is not in the table: see "Changes from the review". Time grows with rows. Not measured:
over 1,000,000 rows, a 50 MiB result, decimals of hundreds of digits. No test measures time: it depends
on the machine.

## Consequences and assumptions

- **The factory-caps assumption is insufficient** (review, below): at those caps a v1-accepted shape
  keeps the process busy almost 4 s. Lost: whole-process responsiveness; numbers unchanged.
- Each shapes request is one history run, not one per shape.
- Text order depends on Node's locale data (`Intl.Collator`): another Node version could order very
  similar texts differently.

## For the tasks that follow

- **Task 8 (batch route).** Group shapes by dataset and parameters and call `runShapedQuery` once per
  group. Shape, slots and `keep` come from the **published page**, never the browser request; the
  browser supplies only variable values. Resolve defaults and relative values there (a range arrives as
  `[desde, hasta]`), check values against variable types, and pass the page's candidates in `fields`.
  `keep` holds chosen-point fields (`set_variable.from`, `open_page.pass`) and those named by widget
  options (ADR 0157). Group `visibleWhen` is enforced there.
- **Task 7 (comparison).** The shifted result is another call with other parameters, same shape.
  `compare.measure` already travels.
- **Tasks 9 and 12 to 15.** `restRow` identifies the rest row and the screen names it with es and en
  keys. `truncated`, `masked` and `shape_not_applicable` must appear as catalog states.
- **Task 5 or 9.** Save or publish can check fields and types unknown to the document against dataset
  columns, warning of `rest_needs_measures` and `sort_by_cumulative` before anyone opens the page.
- **Tasks 28 and 33** (level, trend and bands) slot into this order as steps, with document v2.
- If caps rise, move the engine to a separate thread (`worker_threads`); being pure, it moves unchanged.
- Pushdown to the source remains possible: the binding is declarative.

> **Note of 2026-11-26 (ADR 0162, task 7).** `runShapedQuery` does not compare. From a shape's `compare`
> it only uses `compare.measure`'s column, which travels; it returns no comparison and does not say so.
> Comparison requests go through `runComparedQuery`, in the same data-reading surface list
> (`connection-boundary.test.ts`), and the app calls `shapeResult` from both entry points, not only
> `query-shape.ts`.

## Changes from the review

Reviewed by Opus 5.5 with high effort, on 2026-11-26. Three serious findings: one maintenance-level,
fixed; one maintenance-level, open pending a design decision; one phase-level, open as it changes task
3's contract. Engine numbers match the review's hand calculations (exact sums with integers that do not
fit in a number, average, distinct count, minimum and maximum, share of an average that does not add up
to 1, rest row, nulls at the end, ties, `ne` and `not_in` with nulls, edges of `between`, and an
instant's day in `America/Santiago` at both 2026 clock changes).

### Serious, fixed (of maintenance): the entry point let a surface through without its test

`connection-boundary.test.ts` requires each data-reading surface to call `runQuery`, be in
`ENGINE_CALLERS` and bring a row-and-column test. `runShapedQuery` calls `runQuery` internally: task 8's
route, calling it, would appear in no list. Now there is a `SHAPED_CALLERS` list (empty), and
`shapeResult` is called only from `server/query-shape.ts`. With a test file calling `runShapedQuery` the
new test goes red; without it, green.

### Serious, open (of maintenance): a shape the document accepts leaves the process unable to answer

**Note of 27-Dec-2026:** now fixed: shapes run in separate threads ([ADR
0175](0175-shapes-run-in-threads.md)). What follows describes how it was then.

The assumption above ("caps around factory values") is insufficient. At factory caps (100,000 rows,
under 50 MiB), a `validatePage`-accepted shape, the "worst case" the review added to `shape-measure.ts`
(50 day filters, one group per row, 50 distinct counts and 50 shares, sort by three fields), takes
**3,798 ms** median. The rest of the table was measured with a review harness not kept in the repo: the
entry point's loop (one shape, `await setImmediate()`, next) with a 10 ms timer recording how long it
waited, over 100,000 rows of six texts (13.5 MiB) and a similar shape, sorting by seven fields:

| Measured (Node 24.22.3, development machine)                  | Result    |
| ------------------------------------------------------------- | --------- |
| One shape, on the process thread                              | 4,778 ms  |
| Of which the 50 shares (one exact division per row and field) | ~3,600 ms |
| Three shapes in the entry loop: longest wait by other work    | 9,403 ms  |
| Twelve common shapes (period on `datetime`, group, sum, sort) | 3,905 ms  |
| Copying rows to another thread (`structuredClone`)            | 71 ms     |

- **Yielding between shapes is insufficient**: nothing is served within a shape, and timers do not run
  between the first and second either (two 500 ms blocks with `await setImmediate()` between: a 10 ms
  timer waited 1,003 ms).
- **The common case does reach Speed.** With hour-grain rows, twelve period shapes (group by store, sum,
  sort) take 190 ms filtering by `date` and 291 ms by `datetime`. The table's 3.9 s uses a distinct
  second per row, the day memo's worst case. Hence maintenance-level: only the worst case fails, leaving
  the process unresponsive, and its fix changes the entry point, not the engine tasks 7, 8 and 28 use.
- **Proposed path**, to decide before task 8 exposes the entry point via a route: run shapes off the
  process thread, in a fixed `worker_threads` pool with a memory cap (`resourceLimits`), terminated if
  the requester stops waiting. Copying rows to the thread costs 71 ms at 13.5 MiB, once per dataset.
  Separately, the engine can cut per-row cost where measured: the day filter, comparing instants against
  the zone's day edges computed once per filter; and `share` and `ratio`'s exact division. A
  shape-specific row cap would be a patch: factory caps already reach almost 4 s.
- **Output memory is uncapped too** (minor, open): ten `limit`-less table shapes over 100,000 rows (6.8
  MiB JSON) total 84 MiB; a request admits 2,200 shapes.

### Serious, open (of the phase): the document accepts shapes the engine cannot apply

**Note of 27-Dec-2026:** now closed: publish checks the real columns ([ADR
0177](0177-publishing-runs-the-shape-engine-over-the-columns.md)).

"Solid document" requires every saved page to validate; these validate yet cannot be viewed. All three
are detectable without dataset columns, so the fix belongs in `validatePage`
(`packages/core/src/page-document.ts`), with path and reason, not the engine:

- `limit.rest: true` without `groupBy` or `measures` (`…/shape/limit/rest`);
- a `sort` by a `cumulative`, or a calculated field derived from it (`…/shape/sort/<j>/field`);
- without `groupBy` or `measures`, a calculated field naming itself or a later one
  (`…/shape/calculated/<i>/…`): the engine gives `unknown_field` or `duplicate_field`. Not in the PR's
  «Queda abierto».

It is task 3's approved contract (ADR 0151): the team decides. Page tables merged with task 5 the same
day: if saved pages already use any of the three shapes when v1 is adjusted, it needs a tested
conversion; otherwise not.

### Tests the review adds (they pass)

- `query-shape.test.ts`: a truncated cached result still has no total; two simultaneous requests on one
  dataset hit the source once; two users with different policies, simultaneously on an empty cache, each
  get their own.
- `shape-measure.ts` adds the worst case to its table.
- The clock-change test (`shape.test.ts`), unverified without its guard by the PR: computing days with a
  fixed offset turns it red, as does «los bordes del calendario no rompen el filtro».

> **Note of 2026-11-26 (ADR 0175, fix).** The open serious finding above is fixed: shapes run in a fixed
> `worker_threads` pool with memory and time caps, and the day filter and `share`/`ratio` division cost
> less per row. "Caps and waits" on yielding between shapes no longer applies: the process computes
> none. Each shape's result is unchanged.

> **Note of 2026-11-26 (ADR 0177).** `shapeResult` has a third app caller, `server/page-shape-check.ts`:
> at publish it runs it over dataset columns, with no rows read, to learn what it rejects.

## Note of 2026-11-27 (ADR 0189, fix)

The engine now works on a columnar table, without copying source rows and releasing each column after
its last reader. Output is unchanged; the worst case takes 1.5 s instead of 2.2 in its 384 MiB thread
and needs 200 MiB instead of 312 (ADR 0189).
