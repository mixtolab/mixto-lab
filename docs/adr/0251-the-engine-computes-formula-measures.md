# 0251. The engine computes the formula measures

Phase and task: F3 · 23

Date: 2026-12-27. Status: built, not reviewed. F3 task 23. It applies the contract of
[ADR 0228](0228-formula-language-contract.md) (points 3, 5 and 7) in the engine of
[ADR 0237](0237-the-engine-that-computes-with-the-model.md), with the document of
[ADR 0250](0250-the-data-model-version-2.md). What is marked as **proposal** was not asked for.

## How it is computed

1. **A formula is separated into totals.** A total is a model measure that aggregates a column, or an aggregation
   written in the formula (`SUM([lineas].[unidades] * [lineas].[precio])`). Each one is asked for as one more measure of its
   table: the same paths, permissions, snapshots, conversion and warnings the engine already had. The same total is asked for once,
   however many measures use it.
2. **The calculation between totals is done by the server**, exact to the end. An average enters as its sum and its
   count, without rounding.
3. **The per-row calculation is done by the source**, and only over the rows that remain: the permissions and the filters of the
   question go in an inner layer, behind the connector's barrier. A row that the person cannot see does not
   enter the calculation or make it fail.
4. **`TOTAL` is another grouping** of the same rows, with the breakdowns it keeps. The permissions of the
   paths of all the groupings of that table are asked for, so that a part and its total look at the same.

## Decisions

- **The currency.** The result of each row is converted, not each column. What is divided by an amount (units
  per peso) is divided by the rate.
- **Without a requested currency, if the amounts bring theirs in a column, the formula comes out separated by currency**, and with it
  all its totals: also the counts, the units and each `TOTAL`. The rows that do not say their currency are left out of
  all of them. If not, the sales in one currency would be divided by the receipts of all. A calculation over another table is separated by the
  same column if it reaches it; if it does not, `mixed_units`. When asking for a currency there is no need to separate: there a count does
  include the rows without a currency, which do not add up, and the warning `currency_missing` says how many there are.
- **A share separated by currency is not money.** Its column says which currency its rows are of in
  `splitCurrency`, and `currency` is left for amounts. **Proposal.**
- **The calendar.** Its columns are reached through the table's date, its own or the other the question asks for. A table
  by month cannot read a day column (`grain_not_available`), and whoever does not see the date does not receive the measure. The same
  on breaking down or filtering by a calendar column, which until now showed the days to whoever could not see the date:
  the column comes out empty, and the filter is rejected.
- **Without a requested currency, two amounts of different currencies are not joined** (`mixed_units`). It is looked at measure by measure, with
  the currency each total really arrives in. Nor does a formula separated by currency come out that uses an amount that comes
  from elsewhere, even if it only compares it with zero: there is no column to put the result in.
- **Snapshots.** Each aggregation over a snapshot table is put together over time as the measure where it is written says.
  `TOTAL` cannot remove a time breakdown over snapshots (`not_additive_over_time`), whatever it is called.
- **The rest row.** Each total is computed again from the detail of what was not shown. A `TOTAL` there is that
  of the whole question, also the one that keeps a breakdown: that row has no region to keep. **Proposal.**
- **A formula that only asks for totals** (`TOTAL([venta])`) also asks for its own with all the breakdowns, to know which
  rows the answer has. If its table does not reach that breakdown, the measure is not given. **Proposal**: that it not depend on which
  other measures accompany it.
- **The warnings come out with the name of the measure that was asked**, once each. If two totals warn of the same thing
  the one that counts more rows stays, and without an amount: what was missing in a total is not what the result is missing.
- **`empty_operands`** says in how many rows a part was missing and in which columns, or in how many rows of the answer the
  calculation was missing a total. It is counted after the permissions.
- **`formula_not_available`** changes meaning: now it says which part cannot be computed (`running`, or a function
  that that source does not have). The other measures of the question come out the same.
- **`formula_too_large`**, new: the caps of ADR 0228 hold for all the formulas of the question together. If each
  one fits and all together do not, the whole question fails.

## What changes for whoever calls the engine

`answerModelQuestion` asks for three more pieces of data: `now`, `workspace.timezone` and `workspace.weekStart`. They are for `TODAY()` and
the date functions when the model does not bring its time section; if it brings it, its zone and its week hold.

## Tests

In `model-engine.test.ts`, against Postgres and with an account that only reads. 150 random questions with eleven formulas, in
two zones and with a row policy, give the same as the calculation done by hand over the rows. Currencies,
snapshots, permissions, empty values, the rest row and two fact tables go apart. On breaking 40 parts of the code on purpose the suite
notices, except in one: counting empty values also in the rest row only spends more than needed.

## What not yet

- `RUNNING`, `COMPARED` and `CHANGE` arrived later: [ADR 0254](0254-running-totals-inside-a-formula.md) and
  [ADR 0255](0255-comparing-periods-in-the-model.md).
- The connectors that do not declare formulas: there only the calculations between existing measures are computed.
- Measuring a per-row formula over millions of rows: done in
  [ADR 0265](0265-large-tables-use-the-date-index.md).
- The screen for writing them (task 27).

## Assumptions, and what happens if they fail

- **The statements of a question read the source at different moments** (ADR 0237). If rows come in between one and the other,
  a share may add up to a bit more or less than one. Nothing is saved or lost.
- **The connector's barrier stops the source** from computing the formula before filtering. If it failed, a row that is
  not seen could make the query fail, never enter the figure. The connector's conformance suite tests it.
