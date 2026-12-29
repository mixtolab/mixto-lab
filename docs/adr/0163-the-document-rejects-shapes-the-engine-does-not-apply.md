# 0163. The page document rejects the shapes the engine does not apply

Date: 2026-11-26. Status: accepted, reviewed. Fix: it corrects the contract of F2 task 3 (ADR 0151, page
document v1). What is marked as a proposal was not asked for by the issue. The review added a fourth shape
and a second corpus to the test ("Changes from the review").

## Context

"Solid document" asks that every saved page validate and can be viewed. The review of task 6 (ADR 0160,
"Changes from the review") found three shapes (`shape`) that `validatePage` accepted and that the shape
engine rejects with any dataset:

1. `limit.rest: true` without `groupBy` or `measures`;
2. a `sort` by a `cumulative` calculated field, or by a calculated field that comes from one;
3. without `groupBy` or `measures`, a calculated field that names another declared later, or itself.

None depends on the columns of the dataset, which the document does not know. That is why the fix goes in
`validatePage` and not in the engine or in the check on saving. The review found a fourth of the same class
(without `groupBy` or `measures`, a calculated field with the name of a filter's field), which goes in
with the other three.

## What was decided

**The rules go in the cross rules (`checkPage`), not in the schema.** The v1 schema (`pageV1Schema`) and its
frozen copy (`packages/core/schemas/page.v1.json`) stay as they were. The rules apply to the main shape and
to each shape in `extra`.

| Shape                                                       | Path of the problem                        | Reason                | `params`                            |
| ----------------------------------------------------------- | ------------------------------------------ | --------------------- | ----------------------------------- |
| `rest` without `groupBy` or `measures`                      | `…/shape/limit/rest`                       | `rest_needs_measures` | none                                |
| Sort by a running total or by what comes from one           | `…/shape/sort/<j>/field`                   | `sort_by_cumulative`  | `name`; with a variable, `variable` |
| Calculated field naming one declared later or itself        | `…/shape/calculated/<i>/<clave del campo>` | `unknown_field`       | `name`                              |
| Calculated field with the name of a filter's field (review) | `…/shape/calculated/<i>/name`              | `duplicate_name`      | `name`                              |

- **Two new reasons** in `PAGE_PROBLEM_REASONS`: `rest_needs_measures` and `sort_by_cumulative`. They carry
  the name with which the engine rejects the same thing, so that whoever looks for one finds the other.
- **The third uses `unknown_field`, which already existed.** With `groupBy` or `measures` the document
  already answered that way to a calculated field naming one declared later: the same mistake has the same
  reason and the same path in both cases. The field key is `field`, `numerator` or `denominator`.
- **Sort by a field variable.** It is enough for one of its candidates to be a running total or to come from
  one: the person can choose it. It is the same rule that already held for a candidate the shape does not
  deliver. `params.name` is that candidate.
- **What "coming from a running total" is.** A `cumulative` calculated field, or one that names (in `field`,
  `numerator` or `denominator`) an earlier calculated field that already is. It is the same calculation the
  engine makes (`afterOrder`).
- **The fourth, from the review, uses `duplicate_name`, which already existed.** It applies without
  `groupBy` or `measures`, like the third, and for the same cause: there the field of a filter is a column
  of the dataset, and the output brings all the columns. A calculated field with that name cannot be applied
  with any dataset: if the column exists, the engine gives `duplicate_field`; if it does not exist, the
  filter has no field and it gives `unknown_field`. The problem goes on the name of the calculated field,
  which is what gets fixed. With `groupBy` or `measures` it keeps validating: the output does not bring the
  dataset's columns.
- **What does not change.** `rest: true` with `groupBy` and without `measures` keeps validating: the engine
  applies it and does not add the rest row.

### What "without knowing the columns" means

The document is responsible for what fails even if the dataset lacks nothing. On such a dataset,
`validatePage` accepts a shape if and only if the engine applies it: that is the rule the test pins down.

"It lacks nothing" leaves out this, and only this. Each row says who checks it:

| What is left out                                                                              | Engine problem                      | Who checks it                                            |
| --------------------------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------------- |
| A column the dataset does not have                                                            | `unknown_field`                     | Publishing: `unknown_column` (ADR 0159)                  |
| A column the dataset brings twice                                                             | `ambiguous_field`                   | Publishing: `ambiguous_column` (ADR 0159)                |
| A filter value no type accepts, or two uses of a field with different types                   | `invalid_value`                     | Nobody yet: another change                               |
| A column whose type does not serve the use a measure, a calculated field or the sort gives it | `wrong_type`                        | Nobody, and no other change names it (see the review)    |
| Without `groupBy` or `measures`, a calculated field with the name of a dataset column         | `duplicate_field`                   | Nobody yet: another change                               |
| A column that person cannot see                                                               | `field_masked`                      | The engine, on viewing: depends on who asks (ADR 0032)   |
| The value a variable brings on viewing the page, or a variable that does not arrive           | `invalid_value`, `unknown_variable` | Whoever resolves the variables (tasks 6 and 8, ADR 0151) |
| A cut result                                                                                  | `truncated_input`                   | The engine, on viewing (ADR 0160)                        |

The first two are already checked. The last three are not the document's: they depend on who is looking and
with which values. The three in the middle depend on the dataset and today nobody checks them on publishing.
Of the last of those three, the document is responsible for the part that is seen without the dataset: the
calculated field named like a field the same shape filters (the fourth shape).

Within what it does cover, the test looks at the shape, the slots and the measure of `compare`. It does not
look at the fields the engine receives in `keep` (the chosen point and the widget's options), which whoever
calls the engine builds, not the shape.

### The test that ties the document to the engine

`packages/query/src/shape-page.test.ts`. `core` imports nobody, so the test lives where both are seen.

- **The corpus is not chosen by hand.** It is the product of the alternatives of each part of the shape
  (filters, `groupBy`, measures, calculated fields, sort and limit), built from the closed lists of `core`:
  each filter operation, each aggregation and each calculation operation. The calculated fields go loose,
  chained, forward, over themselves, repeated and over a grouping column.
- **The results.** A made-up dataset with a column of each type the corpus uses, with rows and without them,
  and the same one with one more column per calculated field name. The second one shows that the third
  shape is not fixed by the dataset bringing that column.
- **What it asserts.** For each shape, `validatePage` accepts it if and only if the engine applies it over
  one of those results, with every possible choice of the field variables. It holds in both directions: a
  new engine rule without its pair in the document goes red, and a new document rule the engine does not
  have, too.
- **The second corpus, from the review: generated shapes, with names that collide.** The product crosses the
  operations, but its names were chosen not to collide. The second corpus is 8,000 shapes that come out of
  a fixed seed (the same in every run), with all the names drawn from a pool of six: a grouping column
  repeats, a measure is named like a column, a calculated field like a filter's field, a slot names the
  same thing twice. They also bring what the product leaves fixed: field variables in the slots, the same
  field twice in the sort, the comparison against a grouping column, a widget without a shape and filters
  with an unchosen variable or with a list. With colliding names there is no dataset "that lacks nothing"
  that can be fixed in advance, so each shape is tried with all: one dataset for each subset of the names
  it mentions, with numeric columns. `validatePage` accepts it if and only if the engine applies it over
  one, whatever the person chooses. The test also requires that at least one in four be valid, that at
  least one in four not be, and that among the valid ones there be 20 or more of each class of the list
  `KINDS_OF_ACCEPTED`.
- **The engine's problems, classified.** A table says of each `ShapeProblem` whether it can happen over a
  complete dataset (and then the document has to say it first) or whether it comes from outside. A new
  engine problem does not compile until it is in the table. The test requires that the corpus provoke all
  of the first group and none of the second.

## What is assumed, and what happens if it fails

- **That there are no saved pages anywhere.** No real installation exists, and the page tables entered main
  the same day (task 5). That is why v1 is adjusted without raising the version and without a conversion:
  there is no document to convert. If it failed, a saved page with any of the three shapes would stop
  validating. That page cannot be viewed even today, because the engine rejects it. Nothing is lost or
  changed: the document stays saved as it arrived and can be read; what cannot be done is publishing it
  again or saving another identical version, and the answer says the path and the reason. It is fixed by
  editing the shape.
- **That a new engine rule shows up in the corpus.** The product crosses all the alternatives of the closed
  lists, with the edges of `limit.count`, and the second corpus crosses the names and the parts the product
  leaves fixed. A rule that only fires with a value neither of the two uses (a list of more than three
  items, a particular `count`, a name written a certain way) would not go red. If it happened, the page
  would validate and could not be viewed: the engine rejects it with its reason, without touching anything
  saved. Whoever adds such a rule to the engine adds its alternative to the corpus and, if it is a new
  class of shape, its row to `KINDS_OF_ACCEPTED`.
- **That numeric columns serve each use of the second corpus.** Its datasets bring only `float` columns, and
  its filters, numeric values. An engine rule that depends on the type does not show up there: types belong
  to publishing.
- **That the test's dataset serves each use of the corpus.** If a new engine rule about types breaks it, the
  test goes red with a problem "from outside", and the corpus is adjusted there.

## Proposals: what the issue did not ask for

- **The test asserts both directions**, not only the one the issue asks for. That way the document cannot
  reject a shape the engine applies without someone deciding it either.
- **The texts of the new reasons.** Today no reason of the page document has a language key: ADR 0151 leaves
  them to the editor (task 22 and F3). For when they arrive:

  | Reason                | es                                                                                             | en                                                                                |
  | --------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
  | `rest_needs_measures` | «Lo demás» solo se puede juntar en una fila si la forma agrupa o tiene medidas.                | "The rest" can only be merged into one row when the shape groups or has measures. |
  | `sort_by_cumulative`  | No se puede ordenar por {name}: es un acumulado, y el acumulado se calcula después de ordenar. | Cannot sort by {name}: it is a running total, which is computed after sorting.    |

## For the tasks that follow

- **Whoever changes the shape engine** runs `shape-page.test.ts`. If they add a rejection that does not
  depend on the columns, they add it to `checkPage` too, with its reason and its case in
  `page-document.test.ts`.
- **Whoever changes `checkPage`** in what concerns the shape, the same the other way round.
- **Task 22 and F3 (the editor).** The two new reasons ask for their es and en key, like the others.
- **The check on publishing (`page-references.ts`, ADR 0159).** What depends on the columns is still its
  own, and it is missing the two middle rows of the table above. An idea: run the engine over the real
  columns and zero rows, and so not write its rules in a second place.

## Changes from the review

Reviewed by Fable 5.2 with high effort, on 2026-11-26, on `42286c5`. Two serious ones, both of the phase
and both fixed in the review PR; a third one, of the phase, stays open because it is not in these files.

### Serious, fixed (of the phase): a fourth shape validated and the engine does not apply it with any dataset

Without `groupBy` or `measures`, a calculated field with the name of a filter's field of the same shape:

```json
{
  "filters": [{ "field": "monto", "op": "not_null" }],
  "calculated": [{ "name": "monto", "op": "share", "field": "peso" }]
}
```

`validatePage` accepted it. The engine always rejects it: with the column `monto` it gives
`duplicate_field`, and without it, `unknown_field` (measured with datasets of `peso`, of `monto`, of both
and empty). It is of the same family as the third shape: a name the shape uses as a column of the dataset
and also declares as a calculated field. The fix covered that collision in the fields of the calculated
fields and not in those of the filters. Since it is seen without knowing the columns, it goes in
`validatePage` and not in another change.

Fix: the fourth row of the table of "What was decided". Three new cases in `CASES`
(`page-document.test.ts`): in the main shape, with a filter by variable and in an extra shape. Without the
rule all 3 fail (measured), and the tying test goes red with 33 generated shapes. The automatic rule that
stops it from now on is the second corpus of `shape-page.test.ts`.

Why the tying test did not stop it: its corpus chose the names of the calculated fields so that they were
not columns ("None is a column of the dataset"), and sent every name collision to another change.

### Serious, fixed (of the phase): the tying test did not tie the rules that were not in its corpus

The issue asks for a test with which "a new engine rule cannot open the gap again". With the PR's corpus,
these mutations left the test green. They were run on copies of the engine, the document and the test, and
all use a problem the engine already has, to test the corpus and not the type guard:

| Mutation                                                                   | With the PR's corpus | With the second corpus |
| -------------------------------------------------------------------------- | -------------------- | ---------------------- |
| Engine: no sorting twice by the same field                                 | green                | red                    |
| Engine: a slot does not name a field twice                                 | green                | red                    |
| Engine: a grouping column is not measured                                  | green                | red                    |
| Engine: a field variable in a slot does not choose a running total         | green                | red                    |
| Engine: the comparison does not go against a grouping column               | green                | red                    |
| Engine: a shape with measures has no filter with an unchosen variable      | not run              | red                    |
| Engine: without a shape there is no comparison against a measure           | not run              | red                    |
| Document: `duplicate_name` of a repeated `groupBy` is removed              | green                | red                    |
| Document: `duplicate_name` of a repeated measure is removed                | green                | red                    |
| Document: the field variables of the slots are not checked                 | green                | red                    |
| Control, engine: a running total asks for a sort                           | red                  | red                    |
| Control, document: `duplicate_name` of a repeated calculated field removed | red                  | red                    |

The three of the document are the clearest: they are rules the engine already has and that do not depend on
the columns, and their pair in `validatePage` could be deleted without the test noticing.

Fix: the second corpus ("The test that ties the document to the engine"). It does not replace the product,
which keeps crossing each operation of the closed lists.

Also, `engineProblems` said the engine applies a shape if, for each choice of the person, there was some
dataset that worked. The correct thing is the other way round: there has to be a dataset that works with
every choice, because a page is viewed over one dataset. With both corpora it gives the same; it was left
in the correct form.

### Serious, left open: nobody checked the type of a column, and no other change named it

**Note of 27-Dec-2026:** it is closed now: on publishing the real columns are checked. See the final note.
What follows describes how it was then.

The table of "What 'without knowing the columns' means" sent every `wrong_type` to another change. Another
change (body and comment) names the values of a filter, two uses of the same field and the calculated field
with a column name; it does not name the type of the column a measure, a calculated field or the sort uses.
Measured with `validatePage`, `validatePageWidgets` and `checkPageReferences` (ADR 0159) over a dataset
with decimal `venta`, text `tienda` and `fecha`:

- `avg` over `tienda`: no problem in any of the three, and the engine gives `wrong_type`;
- `share` of the `min` of `fecha`: the same;
- without `groupBy` or `measures`, `share` over `tienda`: the same.

With `sum` over `tienda` publishing does warn, but for the type of the slot (`wrong_column_type`) and only
if the measure goes to a numeric slot. It was not run, it was read in `filterTest`: a filter over a `json`
or `binary` column, and a filter that compares a column with a variable of another type (a decimal one with
a `boolean` variable).

It depends on the columns, so it is not `validatePage`'s: it belongs to publishing, like the rest of the
other change. It was not fixed here because `apps/web/src/server/page-references.ts` does not belong to
this fix. The table was corrected. It remains for another change to name it, or an issue of its own. The
idea at the end of this ADR (run the engine over the real columns and zero rows) covers the whole class.

### Minor ones

- **K6b. The example of the calculated field with a column name is not the one it says.** The body of the PR
  («Queda abierto») and the comment of another change say that
  `calculated: [{ name: "monto", op: "cumulative", field: "monto" }]` passes `validatePage`. It does not:
  it gives `unknown_field` in `…/calculated/0/field`, because of the third rule (it names itself). The case
  that does pass and that the engine rejects with `duplicate_field` is a calculated field with the name of
  a column it does not name: `{ name: "tienda", op: "share", field: "venta" }` (measured). The template's
  rule on K6a and K6b would have stopped it: an example written in the PR is run before writing it.
- **K6b. The body of the PR asserts without a caveat that a new engine rule goes red.** The ADR did carry
  the caveat ("What is assumed"); the PR did not. With the PR's corpus, five new rules gave green (the
  table above).

### What was checked and is fine

- **The PR's figures.** Removing one guard at a time, in `page-document.test.ts` 2, 5 and 4 cases fail, and
  `shape-page.test.ts` goes red with each one. The 12 new cases are 12.
- **The gate.** The two declarations hold: main's reasons test fails with the PR's code because there are two
  more reasons, and the case with aggregation is a guard of what already existed. The review did not run it.
- **The version.** On reading a saved page only the schema is applied (`pageDocument.parse` in
  `readDocument`, `apps/web/src/server/pages.ts`), and the four rules are in the cross rules: a saved page
  with any of the shapes is still read. On saving another version or on publishing, the answer is
  `invalid_page` with the path and the reason. In the repo, no sample page brings any of the four shapes:
  those in `fixtures/page/` validate.
- **The cost.** Measured with two pages of some 620 KB, before adding the fourth rule: 20 widgets with 11
  shapes (220 shapes) and 200 widgets with one. Each shape carries 50 chained calculated fields and 10
  sorts by a variable of 50 candidates. The median of 7 runs of `validatePage` was 25 ms with the fix and
  23 ms with main on the first, and 24 ms and 23 ms on the second. With a running total at the start of
  each chain, 15 ms: each sort gives its problem (2,200 and 2,000) and 101 are returned. The new checks
  walk the calculated fields and the candidates once, and the fourth rule walks the filters once: the cost
  stays linear. Another change (merging schema problems) does not change with this fix.
- **The type guard.** With one more member in `ShapeProblem`, the typecheck of `@mixto/query` fails in the
  `ENGINE_PROBLEMS` table: the test files do go into the typecheck.
- **`unknown_field`.** In the third shape it means the same as in the rest of the document: the named field
  does not exist at that point. Nobody outside `core` decides by that reason.

### Observations

- The two new reasons have no text in es or in en. The issue asked for it, but today no reason of the page
  document has a language key and there is no screen that shows them (ADR 0151). The proposed texts stay in
  this ADR for task 22.
- In the third shape, a calculated field named like the column it accumulates
  (`{ name: "monto", op: "cumulative", field: "monto" }`) receives `unknown_field` on its `field`. It is
  true with any dataset, but the person would be better served by reading that the name collides.
- The tying test compares whether each side accepts or rejects, not with which reason. A shape that the
  document rejects for one reason and the engine for another does not tell which of the two rules is
  missing.

## Approved

**Approved with the changes of the review.** Fable 5.2 with high effort, on 2026-11-26. It is the own review
that approves the summary of a contract in F2 (the internal log, "Contracts approved by the team").

What is approved, as a change to the contract of task 3 (ADR 0151, page document v1), without raising the
schema version:

1. The four rows of the table of "What was decided": the three of the issue and the fourth of the review.
2. Two new reasons in `PAGE_PROBLEM_REASONS`: `rest_needs_measures` and `sort_by_cumulative`.
   `unknown_field` and `duplicate_name` add one case each, with the meaning they already had.
3. The v1 schema and its frozen copy (`packages/core/schemas/page.v1.json`) do not change. A document that
   validated before and does not now is one the engine does not apply with any dataset.
4. The assumption of "What is assumed": there are no saved pages, so there is no conversion. If it failed,
   nothing saved is lost or changed.

What would have to change for the contract to be whole does not belong to this fix: the type of the columns
on publishing ("Serious, left open", above) and the rest of the other change.

## Note of 2026-11-26: what was left to publishing

The three rows of the table that said "Nobody yet" or "Nobody", and the "Serious, left open", are now
checked by publishing (ADR 0177), by running the engine over the real columns, as "For the tasks that
follow" proposed.
