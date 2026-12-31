# 0163. The page document rejects the shapes the engine does not apply

Phase and task: Fix

Date: 2026-11-26. Status: accepted, reviewed. Fix: corrects F2 task 3's contract (ADR 0151, page
document v1). Anything marked as a proposal was not requested by the issue. The review added a fourth
shape and a second test corpus ("Changes from the review").

## Context

"Solid document" requires every saved page to validate and be viewable. Task 6's review (ADR 0160,
"Changes from the review") found three shapes (`shape`) that `validatePage` accepted but the shape
engine rejects with any dataset:

1. `limit.rest: true` without `groupBy` or `measures`;
2. a `sort` by a `cumulative` calculated field, or by one derived from it;
3. without `groupBy` or `measures`, a calculated field naming a later one, or itself.

None depends on dataset columns, unknown to the document. So the fix goes in `validatePage`, not the
engine or the save check. The review found a fourth of the same kind (without `groupBy` or `measures`, a
calculated field named like a filter's field), included with the other three.

## What was decided

**Rules go in cross rules (`checkPage`), not the schema.** The v1 schema (`pageV1Schema`) and its frozen
copy (`packages/core/schemas/page.v1.json`) are unchanged. Rules apply to the main shape and every
`extra` shape.

| Shape                                                 | Path of the problem                        | Reason                | `params`                            |
| ----------------------------------------------------- | ------------------------------------------ | --------------------- | ----------------------------------- |
| `rest` without `groupBy` or `measures`                | `…/shape/limit/rest`                       | `rest_needs_measures` | none                                |
| Sort by a running total or derivative                 | `…/shape/sort/<j>/field`                   | `sort_by_cumulative`  | `name`; with a variable, `variable` |
| Calculated field naming a later one or itself         | `…/shape/calculated/<i>/<clave del campo>` | `unknown_field`       | `name`                              |
| Calculated field named like a filter's field (review) | `…/shape/calculated/<i>/name`              | `duplicate_name`      | `name`                              |

- **Two new reasons** in `PAGE_PROBLEM_REASONS`: `rest_needs_measures` and `sort_by_cumulative`, named
  as the engine's rejections, so searching one finds the other.
- **The third uses `unknown_field`, which already existed.** With `groupBy` or `measures` the document
  already answered so to a calculated field naming a later one: same mistake, same reason and path. The
  field key is `field`, `numerator` or `denominator`.
- **Sort by a field variable.** One candidate being a running total or derivative suffices: the person
  can choose it. Same rule as for a candidate the shape does not deliver. `params.name` is that
  candidate.
- **"Derived from a running total":** a `cumulative` calculated field, or one naming (in `field`,
  `numerator` or `denominator`) an earlier one that already is. Same computation as the engine's
  (`afterOrder`).
- **The fourth, from the review, uses `duplicate_name`, which already existed.** Applies without
  `groupBy` or `measures`, like the third, for the same reason: there a filter's field is a dataset
  column, and the output carries all columns. Such a calculated field works with no dataset: if the
  column exists, `duplicate_field`; if not, the filter lacks its field, `unknown_field`. The problem
  goes on the calculated field's name, which is what gets fixed. With `groupBy` or `measures` it still
  validates: output carries no dataset columns.
- **What does not change.** `rest: true` with `groupBy` and no `measures` still validates: the engine
  applies it without adding the rest row.

### What "without knowing the columns" means

The document answers for what fails even when the dataset lacks nothing. On such a dataset,
`validatePage` accepts a shape if and only if the engine applies it: the rule the test pins.

"Lacks nothing" excludes exactly the following. Each row says who checks it:

| Excluded                                                                        | Engine problem                      | Who checks it                                            |
| ------------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------------- |
| A missing column                                                                | `unknown_field`                     | Publishing: `unknown_column` (ADR 0159)                  |
| A column brought twice                                                          | `ambiguous_field`                   | Publishing: `ambiguous_column` (ADR 0159)                |
| A filter value no type accepts, or two uses of a field with different types     | `invalid_value`                     | Nobody yet: another change                               |
| A column type unfit for its use in a measure, calculated field or sort          | `wrong_type`                        | Nobody, and no other change names it (see the review)    |
| Without `groupBy` or `measures`, a calculated field named like a dataset column | `duplicate_field`                   | Nobody yet: another change                               |
| A column that person cannot see                                                 | `field_masked`                      | The engine, at view: depends on the requester (ADR 0032) |
| A variable's value at view time, or a missing variable                          | `invalid_value`, `unknown_variable` | Whoever resolves the variables (tasks 6 and 8, ADR 0151) |
| A truncated result                                                              | `truncated_input`                   | The engine, at view (ADR 0160)                           |

The first two are already checked. The last three are not the document's: they depend on viewer and
values. The middle three depend on the dataset and nobody checks them at publish today. For the last of
those, the document covers what is visible without the dataset: a calculated field named like one the
same shape filters (fourth shape).

Within scope, the test covers shape, slots and `compare`'s measure, not the engine's `keep` fields
(chosen point and widget options), built by the caller, not the shape.

### The test that ties the document to the engine

`packages/query/src/shape-page.test.ts`. `core` imports nothing, so the test lives where both are
visible.

- **The corpus is not hand-picked.** It is the product of each shape part's alternatives (filters,
  `groupBy`, measures, calculated fields, sort, limit), built from `core`'s closed lists: every filter,
  aggregation and calculation operation. Calculated fields appear loose, chained, forward,
  self-referencing, repeated and over a grouping column.
- **Results.** A mock dataset with a column per type used, with and without rows, plus a variant with
  one extra column per calculated field name. The second shows that a dataset carrying the column does
  not fix the third shape.
- **Assertion.** For each shape, `validatePage` accepts it iff the engine applies it over one of those
  results, for every choice of field variables. Both directions: an unmirrored new engine rule goes red,
  as does a new document rule the engine lacks.
- **Second corpus, from the review: generated shapes with colliding names.** The product crosses
  operations, but its names never collide. The second corpus is 8,000 shapes from a fixed seed, all
  names drawn from a pool of six: repeated grouping columns, measures named like columns, calculated
  fields like filter fields, slots naming the same thing twice. It also varies what the product fixes:
  field variables in slots, a field twice in sort, comparison against a grouping column, a shapeless
  widget and filters with unchosen variables or lists. With colliding names no "lacks nothing" dataset
  can be fixed in advance, so each shape is tried against one dataset per subset of its mentioned names,
  numeric columns. `validatePage` accepts it iff the engine applies it over one, whatever the choice.
  The test also requires at least one in four valid, at least one in four invalid, and 20+ valid of each
  `KINDS_OF_ACCEPTED` class.
- **Engine problems, classified.** A table states whether each `ShapeProblem` can happen on a complete
  dataset (so the document must say it first) or comes from outside. A new engine problem does not
  compile until listed. The test requires the corpus to provoke all of the first group and none of the
  second.

## What is assumed, and what happens if it fails

- **That no saved pages exist.** No real installation exists, and page tables merged the same day (task
  5). So v1 is adjusted without version bump or conversion: nothing to convert. If wrong, a saved page
  with any of the three shapes would stop validating. It cannot be viewed even today, since the engine
  rejects it. Nothing lost or changed: the document stays saved and readable; it cannot be republished
  or saved again unchanged, with path and reason given. Fix by editing the shape.
- **That new engine rules show up in the corpus.** The product crosses all closed-list alternatives with
  `limit.count` edges, and the second corpus crosses names and parts the product fixes. A rule firing
  only on a value neither uses (a list over three items, a specific `count`, a particular name) would
  not go red. Then the page validates but cannot be viewed: the engine rejects it with its reason,
  touching nothing saved. Whoever adds such a rule adds its corpus alternative and, for a new shape
  class, a `KINDS_OF_ACCEPTED` row.
- **That numeric columns suit every second-corpus use.** Its datasets have only `float` columns, its
  filters numeric values. Type-dependent engine rules do not show there: types belong to publishing.
- **That the test dataset suits every corpus use.** If a new type rule breaks it, the test goes red with
  an "outside" problem, and the corpus is adjusted.

## Proposals: what the issue did not ask for

- **The test asserts both directions**, not only the requested one. So the document cannot reject an
  engine-applicable shape without someone deciding it.
- **The texts of the new reasons.** No page document reason has a language key today: ADR 0151 leaves
  them to the editor (task 22 and F3). For then:

  | Reason                | es                                                                                             | en                                                                                |
  | --------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
  | `rest_needs_measures` | «Lo demás» solo se puede juntar en una fila si la forma agrupa o tiene medidas.                | "The rest" can only be merged into one row when the shape groups or has measures. |
  | `sort_by_cumulative`  | No se puede ordenar por {name}: es un acumulado, y el acumulado se calcula después de ordenar. | Cannot sort by {name}: it is a running total, which is computed after sorting.    |

## For the tasks that follow

- **Whoever changes the shape engine** runs `shape-page.test.ts`. A new column-independent rejection
  also goes into `checkPage`, with its reason and case in `page-document.test.ts`.
- **Whoever changes `checkPage`** regarding shapes: likewise in reverse.
- **Task 22 and F3 (the editor).** The two new reasons need es and en keys, like the others.
- **The check on publishing (`page-references.ts`, ADR 0159).** Column-dependent checks remain its job,
  and the two middle rows above are missing. Idea: run the engine over real columns with zero rows, so
  its rules are not written twice.

## Changes from the review

Reviewed by Fable 5.2 with high effort, 2026-11-26, at `42286c5`. Two serious findings, both phase-level
and fixed in the review PR; a third phase-level one stays open, as it is outside these files.

### Serious, fixed (of the phase): a fourth shape validated and the engine does not apply it with any dataset

Without `groupBy` or `measures`, a calculated field named like a filter's field in the same shape:

```json
{
  "filters": [{ "field": "monto", "op": "not_null" }],
  "calculated": [{ "name": "monto", "op": "share", "field": "peso" }]
}
```

`validatePage` accepted it. The engine always rejects it: with column `monto`, `duplicate_field`;
without, `unknown_field` (measured with datasets of `peso`, `monto`, both and empty). Same family as the
third shape: a name used as a dataset column and also declared as a calculated field. The fix covered
that collision in calculated fields' references, not in filters. Visible without columns, so it goes in
`validatePage`, not another change.

Fix: the fourth table row in "What was decided". Three new `CASES` (`page-document.test.ts`): main
shape, variable filter and extra shape. Without the rule all 3 fail (measured), and the tying test goes
red with 33 generated shapes. The automated guard from now on is `shape-page.test.ts`'s second corpus.

Why the tying test missed it: its corpus chose calculated-field names that were not columns ("None is a
column of the dataset") and deferred every name collision to another change.

### Serious, fixed (of the phase): the tying test did not tie the rules that were not in its corpus

The issue requires a test by which "a new engine rule cannot open the gap again". With the PR's corpus,
these mutations stayed green. Run on copies of engine, document and test, all using existing engine
problems, to test the corpus, not the type guard:

| Mutation                                                        | With the PR's corpus | With the second corpus |
| --------------------------------------------------------------- | -------------------- | ---------------------- |
| Engine: no sorting twice on a field                             | green                | red                    |
| Engine: a slot names no field twice                             | green                | red                    |
| Engine: grouping columns are not measured                       | green                | red                    |
| Engine: a slot field variable never picks a running total       | green                | red                    |
| Engine: no comparison against a grouping column                 | green                | red                    |
| Engine: measure shapes have no unchosen-variable filter         | not run              | red                    |
| Engine: no comparison against a measure without a shape         | not run              | red                    |
| Document: repeated-`groupBy` `duplicate_name` removed           | green                | red                    |
| Document: repeated-measure `duplicate_name` removed             | green                | red                    |
| Document: slot field variables unchecked                        | green                | red                    |
| Control, engine: running totals require a sort                  | red                  | red                    |
| Control, document: repeated-calculated `duplicate_name` removed | red                  | red                    |

The three document ones are clearest: existing column-independent engine rules whose `validatePage`
mirrors could be deleted unnoticed.

Fix: the second corpus ("The test tying document to engine"). It does not replace the product, which
still crosses each closed-list operation.

Also, `engineProblems` considered a shape applicable if every choice had some working dataset. The
reverse is right: one dataset must work with every choice, since a page is viewed over one dataset. Both
corpora give the same result; the correct form was kept.

### Serious, left open: nobody checked the type of a column, and no other change named it

**Note of 27-Dec-2026:** now closed: publish checks real columns. See the final note. What follows
describes how it was then.

The "What 'without knowing the columns' means" table deferred every `wrong_type` to another change. That
change (body and comment) names filter values, two uses of a field and the column-named calculated
field, but not column types used by measures, calculated fields or sort. Measured with `validatePage`,
`validatePageWidgets` and `checkPageReferences` (ADR 0159) over a dataset with decimal `venta`, text
`tienda` and `fecha`:

- `avg` over `tienda`: no problem in any of the three, while the engine gives `wrong_type`;
- `share` of the `min` of `fecha`: the same;
- without `groupBy` or `measures`, `share` over `tienda`: the same.

With `sum` over `tienda` publish does warn, but on slot type (`wrong_column_type`) and only for numeric
slots. Not run, read in `filterTest`: a filter on a `json` or `binary` column, and one comparing a
column to a variable of another type (decimal vs `boolean`).

It depends on columns, so not `validatePage`'s but publish's, like the rest of that change. Not fixed
here since `apps/web/src/server/page-references.ts` is outside this fix. The table was corrected. It
remains for another change or issue to name it. The idea at the end (run the engine over real columns
with zero rows) covers the whole class.

### Minor ones

- **K6b. The column-named calculated field example is not what it claims.** The PR body («Queda
  abierto») and another change's comment say
  `calculated: [{ name: "monto", op: "cumulative", field: "monto" }]` passes `validatePage`. It does
  not: `unknown_field` at `…/calculated/0/field`, via the third rule (self-reference). The passing case
  the engine rejects with `duplicate_field` is a calculated field named like a column it does not
  reference: `{ name: "tienda", op: "share", field: "venta" }` (measured). The template's K6a/K6b rule
  would have caught it: run examples before writing them into the PR.
- **K6b. The PR body asserts without caveat that new engine rules go red.** The ADR carried the caveat
  ("What is assumed"); the PR did not. With the PR's corpus five new rules stayed green (table above).

### What was checked and is fine

- **The PR's figures.** Removing one guard at a time, 2, 5 and 4 cases fail in `page-document.test.ts`,
  and `shape-page.test.ts` goes red each time. The 12 new cases are 12.
- **The gate.** Both declarations hold: main's reasons test fails on the PR's code due to two more
  reasons, and the aggregation case guards existing behavior. The review did not run it.
- **The version.** Reading a saved page applies only the schema (`pageDocument.parse` in `readDocument`,
  `apps/web/src/server/pages.ts`), and the four rules are cross rules: saved pages with those shapes
  still read. Saving another version or publishing answers `invalid_page` with path and reason. No repo
  sample page has any of the four shapes: those in `fixtures/page/` validate.
- **The cost.** Measured on two ~620 KB pages, before the fourth rule: 20 widgets with 11 shapes (220
  shapes) and 200 widgets with one. Each shape has 50 chained calculated fields and 10 sorts on a
  50-candidate variable. Median of 7 `validatePage` runs: 25 ms with the fix vs 23 ms with main on the
  first, 24 vs 23 ms on the second. With a running total at each chain start, 15 ms: every sort errors
  (2,200 and 2,000) and 101 are returned. New checks walk calculated fields and candidates once, the
  fourth rule walks filters once: cost stays linear. Another change (merging schema problems) is
  unaffected.
- **The type guard.** Adding a `ShapeProblem` member fails `@mixto/query`'s typecheck on the
  `ENGINE_PROBLEMS` table: test files are typechecked.
- **`unknown_field`.** In the third shape it means what it does elsewhere: the named field does not
  exist at that point. Nothing outside `core` branches on that reason.

### Observations

- The two new reasons have no es or en text. The issue asked for it, but no page document reason has a
  language key today and no screen shows them (ADR 0151). Proposed texts stay here for task 22.
- In the third shape, a calculated field named like the column it accumulates
  (`{ name: "monto", op: "cumulative", field: "monto" }`) gets `unknown_field` on `field`. True for any
  dataset, but a name-collision message would serve the user better.
- The tying test compares accept/reject, not reasons. A shape rejected by document and engine for
  different reasons does not reveal which rule is missing.

## Approved

**Approved with the review's changes.** Fable 5.2 with high effort, 2026-11-26. This own review approves
an F2 contract summary (internal log, "Contracts approved by the team").

Approved, as a change to task 3's contract (ADR 0151, page document v1), without bumping the schema
version:

1. The four rows of the "What was decided" table: the issue's three and the review's fourth.
2. Two new reasons in `PAGE_PROBLEM_REASONS`: `rest_needs_measures` and `sort_by_cumulative`.
   `unknown_field` and `duplicate_name` gain one case each, with their existing meanings.
3. The v1 schema and its frozen copy (`packages/core/schemas/page.v1.json`) do not change. A document
   that validated before but not now is one the engine applies with no dataset.
4. The "What is assumed" assumption: no saved pages, hence no conversion. If wrong, nothing saved is
   lost or changed.

What a complete contract still needs is outside this fix: column types at publish ("Serious, left open",
above) and the rest of the other change.

## Note of 2026-11-26: what was left to publishing

The three "Nobody yet"/"Nobody" rows and the "Serious, left open" are now checked at publish (ADR 0177),
by running the engine over real columns, as "For the tasks that follow" proposed.
