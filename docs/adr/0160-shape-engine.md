# 0160. The shape engine over cached results

Date: 2026-11-26. Status: accepted, reviewed. F2 task 6. What is marked as a proposal was not asked for by
the plan.

## Context

The rationale of F2 ("Data binding") asks that the shape be computed on the server over the result that is
already in the F1 cache: one dataset feeds many widgets with a single query to the source. The page document
(ADR 0151) already says how a shape is named, with a closed list of operations and without SQL or formulas.
What was missing was saying what each one does.

## What was decided

**1. Two pieces.**

- The engine, `shapeResult` in `packages/query/src/shape.ts` (and the values in `shape-values.ts`), is pure:
  it receives columns, rows and whether they came cut, the shape and the context. It reads nothing and does
  not change what it receives. It adds no dependencies.
- The entry point, `runShapedQuery` in `apps/web/src/server/query-shape.ts`, runs the published dataset with
  `runQuery` (origin `page`) and applies each shape over that single result.

**2. Isolation is not the engine's: it is the path's.** The entry point builds no keys, does not read the
cache, does not receive from whoever calls a result or its key, and does not save the shapes. The data of
each request is what `runQuery` handed to whoever asks, with their permission, their access decision and the
key of ADR 0041 (workspace, connection, connection state, dataset, version and decision). The zone and the
language are read from the workspace row, after `runQuery`.

**3. The order.** Filters; group and aggregate; calculated fields that do not look at a running total; sort;
limit and rest; running totals and what comes from them; and at the end only the columns used by the slots,
`compare.measure` and `keep` are delivered (proposal: "only what each widget draws travels to the
browser").

**4. Filters.**

- A null meets no comparison, not even `ne` or `not_in`, as in SQL. That is what `is_null` and `not_null`
  are for.
- `between` includes both ends. The wrong way round it brings nothing.
- A plain date over a `datetime` compares the whole day: "up to the 31st" includes all of the 31st. An
  instant (with `Z`) falls on whatever day it is in the workspace's zone; a clock time, on its own. With a
  full date and time it is compared by time, and an instant is not compared with a clock time
  (`invalid_value`).
- Text is equal letter by letter. For `gt` and `lt` the workspace's language rules.
- A variable not chosen (`null`, and as a proposal also the empty text or list, the "empty" of
  `visibleWhen`) does not filter. A variable that did not arrive is `unknown_variable`: never one filter
  fewer.
- The list of `in` and `not_in` that arrives by variable admits up to 10,000 values (`SHAPE_LIST_MAX`,
  proposal).

**5. Exact numbers.** `integer` and `decimal` are added as big integers with a scale, never as a JavaScript
number.

| Operation                               | Type it delivers                                                                                            |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `sum`                                   | That of the column. An `integer` that does not fit exactly travels as text                                  |
| `avg`                                   | `decimal` (or `float` from `float`): up to 12 decimals more than the column, half away from zero (proposal) |
| `count`, `count_distinct`, `count_rows` | `integer`                                                                                                   |
| `min`, `max`                            | That of the column: every type with an order (`json` and `binary` have none)                                |
| `ratio`, `share`                        | `float`. Between exact values it divides only once over the integers: `0.3 / 0.1` gives 3                   |
| `cumulative`                            | That of its field                                                                                           |

`float` is added with compensation (Neumaier). With a zero or null divisor, `ratio` and `share` are null. As
in SQL, the sum, average, minimum and maximum of no values are null, and the counts, zero. Without
`groupBy`, a total without rows is one row; with `groupBy`, none. Null is a group. To group and count
distinct, `1.5` and `1.50` are the same value, and two JSONs with the keys in another order too. Text is not
normalized.

**6. Measures that do not add up.** The total of a field is the measure computed over all the rows that
passed the filter, never the sum of the output rows. From there come:

- `share`: the value over that total, from before the limit. With a distinct count or an average, the shares
  do not add up to 1. The total of a ratio is the ratio of the totals, and that of a running total, the
  total of its field: `share` of a running total is the Pareto curve.
- The rest row: each measure is computed from the result rows of the groups that were left out. Its
  grouping columns go as `null`, and `restRow` says which it is (a real group can also be `null`). The
  screen puts its name. Without measures there is no row.
- `cumulative`, on the other hand, is what its name says: the running sum of the rows as they ended up. Over
  an average or a distinct count it adds those numbers.

**7. Sort.** Null goes at the end in both directions (proposal). Text is sorted with the workspace's
language, and the codes break ties. A `datetime` is sorted by time: as text, `…00.5Z` would come before
`…00Z`. With groups, a tie is broken by the grouping columns, from smallest to largest (proposal), so that
the top N do not depend on the order the source delivered. Without groups, what ties stays as it came.
Without `sort`, the order is that of the result, and `limit` takes the first ones.

**8. What is not computed.** Each case is an error with its reason (`validation_failed`, with
`details.reason = "shape_not_applicable"` and `details.problem`), without data values:

| `problem`             | When                                                                                                        |
| --------------------- | ----------------------------------------------------------------------------------------------------------- |
| `unknown_field`       | The field is not there. A hidden column gives the same as one that does not exist                           |
| `ambiguous_field`     | The result brings two columns with that name and the shape names it                                         |
| `duplicate_field`     | The output would have two fields with the same name                                                         |
| `wrong_type`          | `sum` of a text, sort or comparison filter over `json`, and so on                                           |
| `field_masked`        | A filter over a column that arrives empty because of permissions: it would give zero rows and a false total |
| `unknown_variable`    | A variable the shape names is missing                                                                       |
| `invalid_value`       | The value of a filter or a variable is not of its type, or the metric selector asks for a field not offered |
| `rest_needs_measures` | `limit.rest` without `groupBy` or `measures`                                                                |
| `sort_by_cumulative`  | `sort` by a running total, or by something that comes from it: the running total depends on the order       |
| `truncated_input`     | The result came cut and the shape groups, aggregates, sorts, limits or computes a share                     |

- **Cut.** A total, a sort or the top N over part of the rows look complete and are not, so they are not
  computed (proposal). Filters, ratios and a running total without a sort are, and the output carries
  `truncated: true`.
- **Columns empty because of permissions** (ADR 0032). Every measure or calculated field that comes from one
  arrives null and with `masked`, `count` too: "0" would be a false piece of data.
- **Metric selector.** The engine receives what was chosen and the candidates of the variable, and only
  admits a candidate. That way a web address does not put another column of the result in a slot.
- In the entry point, a shape that fails does not leave the others without data. Any other error does come
  out.

**9. Caps and waits.**

- A request admits up to `SHAPED_RESULTS_MAX` shapes (`PAGE_MAX_WIDGETS` times 1 plus
  `PAGE_MAX_EXTRA_RESULTS`: 2,200).
- The engine is synchronous and waits for nothing. It is bounded by the rows of the result, which the query
  engine cuts at `QUERY_MAX_ROWS` and `QUERY_MAX_RESULT_MB`, and by the operations the schema lets be named
  (50 filters, 10 groupings, 50 measures, 50 calculated fields, 10 sorts).
- Between one shape and the next the entry point gives the turn back to the process and looks at the signal
  of whoever asks: if they stopped waiting, it does not compute the rest. A shape already started is not
  cut.
- There is no shape cache or in-memory list that outlives the request. The memory of numbers read from a
  column and that of the day of each instant live as long as a shape and have at most one entry per row.

## Cost, measured

`pnpm exec tsx packages/query/src/measure/shape-measure.ts Etc/GMT+3` (100,000 rows and 8 columns, the
factory row cap; 8.8 MiB in JSON; Node 24.22.3, on the development machine). Median of 5 runs. The last
column is the same command with `1000000` at the end.

| Case                                        | 100,000 rows | 1,000,000 rows |
| ------------------------------------------- | ------------ | -------------- |
| Without a shape (only picking columns)      | 11 ms        | 154 ms         |
| Total: sum, average and distinct            | 17 ms        | 204 ms         |
| 200 groups, sort and first 10 with rest     | 50 ms        | 669 ms         |
| One group per row, with ratio and sort      | 169 ms       | 2,279 ms       |
| Sort by two texts                           | 138 ms       | 2,185 ms       |
| Filter by day over instants                 | 271 ms       | 2,934 ms       |
| 50 decimal filters that let everything pass | 522 ms       | 5,258 ms       |
| 50 decimal sums by 200 groups               | 66 ms        | 787 ms         |
| 50 distinct counts of text                  | 311 ms       | 2,976 ms       |

The table does not have the worst case: it is in "Changes from the review". Time grows with the rows. More
than 1,000,000 rows was not measured, nor a result of 50 MiB or decimals of hundreds of digits. No test
measures times: they depend on the machine.

## Consequences and assumptions

- **The assumption about the factory caps is not enough** (review, below): with those caps, a shape that the
  v1 document accepts keeps the process busy almost 4 s. What is lost is response time of the whole
  process; the numbers do not change.
- Each request for shapes is one run of the history, not one per shape.
- Text order depends on Node's language data (`Intl.Collator`): another version of Node could order two very
  similar texts differently.

## For the tasks that follow

- **Task 8 (batch route).** Group the shapes by dataset and parameters and call `runShapedQuery` once for
  each group. The shape, the slots and `keep` come from the **published page**, never from the browser's
  request; from the browser only variable values arrive. Resolve there the default and relative values (a
  range arrives as `[desde, hasta]`), check each value against the type of its variable, and pass the page's
  candidates in `fields`. In `keep` go the fields of the chosen point (`set_variable.from`,
  `open_page.pass`) and those named by the widget's options (ADR 0157). `visibleWhen` by group is honored
  there.
- **Task 7 (comparison).** The shifted result is another call, with other parameters; its shape is the same.
  `compare.measure` already travels.
- **Tasks 9 and 12 to 15.** `restRow` says which is the rest row and the screen names it with its es and en
  keys. `truncated`, `masked` and `shape_not_applicable` have to be seen as states of the catalog.
- **Task 5 or 9.** On saving or publishing, the fields and types the document does not know can be checked
  against the columns of the dataset, warning of `rest_needs_measures` and `sort_by_cumulative` before
  someone opens the page.
- **Tasks 28 and 33** (level, trend and bands) come in as steps of this same order, with version 2 of the
  document.
- If the caps are raised, moving the engine to a separate thread (`worker_threads`) is the way out; the
  engine is pure and can be moved without changing it.
- Pushing the shape down to the source is still possible: the binding is declarative.

> **Note of 2026-11-26 (ADR 0162, task 7).** `runShapedQuery` does not compare. Of a shape's `compare` it
> only uses the column of `compare.measure`, which travels; it returns no comparison and does not say it did
> not make it. A result that asks for a comparison goes through `runComparedQuery`, which is in the same list
> of surfaces that read data (`connection-boundary.test.ts`), and `shapeResult` is called in the app from
> both entry points, not only from `query-shape.ts`.

## Changes from the review

Reviewed by Opus 5.5 with high effort, on 2026-11-26. Three serious ones: one of maintenance, fixed; another
of maintenance, open, because it asks for a design decision; and one of the phase, open, because it changes
the contract of task 3. The engine's numbers match those computed by hand by the review (exact sums with
integers that do not fit in a number, average, distinct count, minimum and maximum, share of an average that
does not add up to 1, rest row, nulls at the end, ties, `ne` and `not_in` with nulls, edges of `between`,
and the day of an instant in `America/Santiago` at both clock changes of 2026).

### Serious, fixed (of maintenance): the entry point let a surface through without its test

`connection-boundary.test.ts` asks that each surface that reads data call `runQuery`, be in
`ENGINE_CALLERS` and bring its test of rows and columns. `runShapedQuery` calls `runQuery` inside: the route
of task 8, which is going to call it, did not show up in any list. Now there is a list of its own,
`SHAPED_CALLERS` (empty), and `shapeResult` is only called from `server/query-shape.ts`. With a test file
that calls `runShapedQuery`, the new test goes red; without it, green.

### Serious, open (of maintenance): a shape the document accepts leaves the process unable to answer

**Note of 27-Dec-2026:** it is fixed now: shapes run in separate threads
([ADR 0175](0175-shapes-run-in-threads.md)). What follows describes how it was then.

The assumption above ("caps of the order of the factory ones") is not enough. With the factory caps (100,000
rows, under the 50 MiB) and a shape that `validatePage` accepts, the "worst case" the review added to
`shape-measure.ts` (50 filters by day, one group per row, 50 distinct counts and 50 shares, sort by three
fields) takes **3,798 ms** of median. The rest of the table was measured with a harness of the review that
did not stay in the repo: the same loop as the entry point (one shape, `await setImmediate()`, the next)
with a 10 ms timer that notes how long it waited, over 100,000 rows of six texts (13.5 MiB) and a similar
shape, with sort by seven fields:

| What was measured (Node 24.22.3, development machine)              | Result    |
| ------------------------------------------------------------------ | --------- |
| One shape, on the process thread                                   | 4,778 ms  |
| Of that, the 50 shares (one exact division per row and field)      | ~3,600 ms |
| Three shapes in the entry point's loop: the most other work waited | 9,403 ms  |
| Twelve common shapes (period over a `datetime`, group, sum, sort)  | 3,905 ms  |
| Copying the rows to another thread (`structuredClone`)             | 71 ms     |

- **Giving the turn back between shapes is not enough**: inside a shape nothing is served, and between the
  first and the second timers do not run either (with two blocks of 500 ms and `await setImmediate()`
  between them, a 10 ms timer waited 1,003 ms).
- **The common case does reach Speed.** With rows at hour grain, twelve period shapes (group by store, sum
  and sort) take 190 ms filtering by a `date` and 291 ms by a `datetime`. The 3.9 s of the table are with a
  different second per row, the worst case for the memory of days. That is why the serious item is one of
  maintenance: what fails is the worst case, which leaves the process unable to answer, and its fix changes
  the entry point, not the engine that tasks 7, 8 and 28 use.
- **Proposed path**, to decide before task 8 exposes the entry point to a route: the shape runs outside the
  process thread, in a fixed pool of `worker_threads` with a memory cap (`resourceLimits`), which is
  terminated if whoever asks stops waiting. Copying the rows to the thread costs 71 ms with 13.5 MiB, once
  per dataset. Apart from that, the engine can lower its cost per row where it was measured: the day filter,
  comparing the instant against the edges of the day in the zone, computed once per filter; and the exact
  division of `share` and `ratio`. A row cap of the shape's own would be a patch: with the factory caps you
  already get to almost 4 s.
- **The memory of the output has no cap either** (minor, open): ten table shapes without `limit` over a
  result of 100,000 rows (6.8 MiB in JSON) add up to 84 MiB of memory; a request admits 2,200 shapes.

### Serious, open (of the phase): the document accepts shapes the engine cannot apply

**Note of 27-Dec-2026:** it is closed now: on publishing the real columns are checked
([ADR 0177](0177-publishing-runs-the-shape-engine-over-the-columns.md)).

"Solid document" asks that every saved page validate; these validate and cannot be viewed. All three are
recognized without knowing the columns of the dataset, so the fix goes in `validatePage`
(`packages/core/src/page-document.ts`), with path and reason, and not in the engine:

- `limit.rest: true` without `groupBy` or `measures` (`…/shape/limit/rest`);
- a `sort` by a `cumulative`, or by a calculated field that comes from it (`…/shape/sort/<j>/field`);
- without `groupBy` or `measures`, a calculated field that names another calculated field declared later or
  itself (`…/shape/calculated/<i>/…`): the engine gives `unknown_field` or `duplicate_field`. This one was
  not in the «Queda abierto» of the PR.

It is the approved contract of task 3 (ADR 0151): the team decides it. The page tables entered main with
task 5 the same day: if on adjusting it there are already saved pages with any of the three shapes,
adjusting v1 asks for its conversion with a test; if there are none, it does not.

### Tests the review adds (they pass)

- `query-shape.test.ts`: a cut result that comes out of the cache still has no total; two requests at once
  over the same dataset go once to the source; two people with different policies, at once and with an empty
  cache, each receive their own.
- `shape-measure.ts` adds the worst case to its table.
- The clock change test (`shape.test.ts`), which the PR had not tried without its guard: with the day
  computed with a fixed offset, it goes red, and so does «los bordes del calendario no rompen el filtro».

> **Note of 2026-11-26 (ADR 0175, fix).** The "serious, open" above was fixed: shapes run in a fixed pool of
> `worker_threads` with a memory and time cap, and the day filter and the division of `share` and `ratio`
> cost less per row. What "Caps and waits" says about giving the turn back to the process between one shape
> and the next is no longer so: now the process computes none. The result of each shape is the same.

> **Note of 2026-11-26 (ADR 0177).** `shapeResult` has a third caller in the app,
> `server/page-shape-check.ts`: on publishing it runs it over the columns of a dataset, without rows read,
> to ask it what it rejects.

## Note of 2026-11-27 (ADR 0189, fix)

The engine works inside with a table by columns, without copying the source rows and releasing each column
after its last reader. What it delivers did not change; the worst case takes 1.5 s instead of 2.2 in its
384 MiB thread and needs 200 MiB instead of 312 (ADR 0189).
