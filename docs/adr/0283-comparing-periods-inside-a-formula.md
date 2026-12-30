# 0283. Comparing periods inside a widget formula

Phase and task: F3 · 23

Date: 2026-12-28. Status: proposed, not reviewed. Task 23 of F3, third part of
[ADR 0274](0274-formulas-in-a-widget.md). It takes `COMPARED` and `CHANGE` of
[ADR 0228](0228-formula-language-contract.md) to the widgets that read a dataset, with the comparison of
[ADR 0162](0162-period-comparison.md).

## Context

The contract is already approved: `COMPARED` and `CHANGE` use the period the widget already compares with (`compare`), and
adding them does not change what is saved. Until now the page could not be saved with them. In a data model they are
already computed ([ADR 0255](0255-comparing-periods-in-the-model.md)).

The usual comparison computes the shape in each period and then pairs the rows. A formula with `COMPARED`
needs the figure of the other period **before**: to order by the change, keep the first ones, fill the rest
row and accumulate.

## Decision

### What is saved

Nothing new. The page check changes like this:

- `COMPARED` and `CHANGE` are accepted if the widget (or the `extra` shape that uses them) compares with another period: a
  fixed one, a saved rule or the comparison switch.
- Without a comparison, or compared with another measure, they are still rejected (`formula_not_in_widget`, `what: "comparison"`): the
  figure would never come out.

### How it is computed

- **The other period is counted with its own rows**, with the same filters, breakdowns and measures of the shape, in the
  same shape engine. Each aggregation that goes inside `COMPARED` is computed there, exactly, the same as in the period of the
  question. The final calculation is made by the same formula (`compileFinal`).
- **Each group reads that of its pair**, with the same rule that pairs the rows of the usual comparison: the
  same keys and, for the date, the one the rule says (a day, a month, an own calendar).
- **Without a pair** (29 February against a year without it) it goes empty. **With a pair and no rows** (a store that did not
  sell before), each aggregation is that of no row: counting gives zero and summing goes empty. It is what the model does.
- **The rest row** reads, in the other period, the rows of everything that is not the pair of a group that stayed in
  view: those of the groups cut off and those of the ones that only existed before. It is what the usual
  comparison already does with the rest.
- **It is ordered, cut and accumulated** by a formula with `CHANGE` like by any other. One that uses it is not
  compared again: it brings only its column, and the other period does not even compute it.
- **That the series be by days** (ADR 0162, the day the time changes at midnight) is decided over all the groups
  of the two periods, before cutting: what a formula gives does not depend on the limit. In a widget with one of these
  formulas, the usual comparison uses that same decision. Without them, nothing changes.
- **The source summarizes none of this.** Comparing already asks for all the rows of the two periods (`comparison_truncated`
  if they do not fit). If the result does not fit and the widget does not compare, the formula arrives empty without asking the source for anything.

### Without a period to compare with

With the switch on "sin comparar", the figure arrives empty and the widget says so (`comparison_required`, with text in es and
en). The other figures are computed the same.

### Permissions

The same as the usual comparison: the other period comes out of the same query with the access of whoever looks, and a
formula that names a sensitive column arrives empty and marked in both.

## What is assumed, and what happens if it fails

- **The two queries read the source at different moments**, as in ADR 0162. If rows come in between one and the other, the
  change counts them on one side. Nothing is saved or lost.
- **`TOTAL` and `COMPARED` do not nest**: the language rejects it in both directions (`wrong_level`). The engine counts
  a grouping of the other period with fewer breakdowns by its own key anyway, in case the language opens it later.
- **The warning of half-empty rows (`empty_operands`) speaks of the rows of the answer**: what stayed half empty in the other
  period is not counted there. That of groups does look at both, as ADR 0228 says.

## Tests

- `compare-formulas.test.ts`: cases by hand (the rule with 29 February, the filters of the shape in the other period,
  a new store, the rest, the order by the change, the running total, the own calendar, a widget whose only figure is a change, and without another period), and
  a hundred random shapes where `COMPARED(x)` and `CHANGE(x)` give the same as the usual comparison of a column `x`.
  Breaking on purpose the pair rule or the rest makes two or three of them fail.
- `query-compare.test.ts`: against Postgres, the total and the stores give the same as SQL written by hand, and with the
  switch off they arrive empty with their warning.
- `page-document.test.ts`: the page is accepted with a period, a rule or the switch, and is rejected against another measure.

## Alternatives ruled out

- **Computing the whole shape in the other period and reading from its rows.** With an `AVERAGE` inside, the figure would pass through
  its text and lose the exact division; and the rest row cannot be built from the rows already cut.
- **The source summarizing the other period.** Comparing already needs all the rows, and it would be a second path to test.
- **Rejecting the page if the widget compares with the switch.** Whoever looks can choose not to compare: the figure goes
  empty and it is said, as in the model.
