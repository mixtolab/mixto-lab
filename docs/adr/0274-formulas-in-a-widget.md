# 0274. A formula written in a widget

Phase and task: F3 · 23

Date: 2026-12-27. Status: approved (the team, 27-Dec-2026 22:58 UTC). Task 23 of F3. It connects the formula language ([ADR 0228](0228-formula-language-contract.md))
with the widgets that read a dataset without a data model ([ADR 0151](0151-page-document-v1.md),
[ADR 0160](0160-shape-engine.md)).

## Context

A widget without a model only has three fixed calculations: ratio, share and running total. A margin
(`(SUM([venta]) - SUM([costo])) / SUM([venta])`) cannot be written. The language already exists and is computed the same on the
server and in the source, but no widget calls it.

## Decision

### 1. What is saved (contract)

1. **A fourth kind of calculated field**, alongside the three there are:

   ```json
   { "name": "margen", "op": "formula", "formula": { "kind": "call", "fn": "divide", "args": ["…"] } }
   ```

   The structure of ADR 0228 is saved, not the text. The field is used in the slots, the order and the options like any
   other.
2. **`showFormula`, optional**: whether whoever looks at the widget can see the formula. Without it, it is seen. Whoever builds the
   page decides it, formula by formula. It is not a permission: it only says what is drawn.
3. **The page moves to version 3.** Only something optional is added: no saved page changes or looks different, and the
   conversion touches nothing. The version goes up because ADR 0151 asks for it.

### 2. What it can name

- **A column of the dataset**, inside an aggregation or in a breakdown of `TOTAL`. If the widget does not group or aggregate, the formula
  goes row by row (`[precio] * [cantidad]`) and the columns are named loose.
- **A measure or another calculated field of the same widget**, declared before. It has the same value as in its column.
- **A page variable of a single value** (`@meta`). With nothing chosen it is an empty value, and the answer warns it
  with `empty_variable` and its name.
- **`TOTAL`** respects the filters of the widget and the permissions. **`RUNNING`** follows the final order of the rows, and one cannot
  order by it.
- **`COMPARED` and `CHANGE`** use the period the widget already compares with (`compare`). They go in the third part. Until
  then the page cannot be saved and says why. Adding them later does not change the contract.

### 3. Permissions

Those of ADR 0228, point 10, without exception:

- With a **sensitive** column without permission anywhere in the formula, also in a condition or through
  another measure, the field arrives empty and marked, **without being computed**. One cannot order by it to guess it.
- With a **hidden** column, the formula answers as if the column did not exist, and its text does not travel: it would name the column.
- The row policy goes first, on both paths.

### 4. The two paths give the same figure

- **The result fits in the cache**: the shape engine computes the aggregations over the rows it already received.
- **It does not fit**: the source does the aggregations and the server the final calculation (ADR 0226). If the source does not know how to compute
  something, the widget says why. It never shows a figure made with a part of the rows.
- The rest row and the totals are computed from their rows, not by adding up what is seen.

### 5. What whoever looks sees

The widget says which formula each field uses, written as in the editor, unless whoever built the page
turns it off. It also says whether something stayed empty for lack of a part (`empty_operands`).

## How it is computed, in detail

- **The rest row** exists also if the widget only has formulas. It is computed from all the rows that were left
  outside the cap.
- **Share of a formula**: it divides by the value of the formula over all the rows, not by the sum of what is seen.
  Without grouping, by the sum of its rows.
- **Ordering in the source** by a formula is only possible if the formula is a loose aggregation or a measure under another name.
  Through a calculation between totals, the source delivers all the groups and the server orders; if they do not fit, the widget says so.
- **The data changes between one query and the next**: if a group appears in one and not in the other, it fails with
  `source_changed` and can be retried. Two moments are not mixed.
- **The zeros the database adds.** MySQL and MariaDB deliver an exact number padded with zeros, at least up to the decimals that
  the connector promises (`exactNumbers.decimals`): 30 in MySQL, and in MariaDB 30 or the 38 it keeps, depending on the calculation. They are removed
  only if they reach that amount or exceed it: with fewer, they are the decimals of the column. Removing trailing zeros never changes the figure.
- **Publishing checks the formula against the real columns.** Each problem says which formula it is in and what it has
  (`formula_<reason>`), with its text in es and en.
- **What travels to the screen** is the text of the formula, not its structure. It is built after computing, so if a
  formula names a column hidden from whoever looks, the widget fails before and the text does not come out. It arrives closed under
  "Cómo se calcula".
- **A variable not chosen** is named by its label: "Falta elegir: Meta del mes".
- **The currency and the unit** of the figure come from the columns the formula uses. `SUM([monto]) * 2` is money;
  `[venta] / TOTAL([venta])` is not. The label and the decimals are chosen by whoever builds the widget: no column lends them. If the
  formula divides and nobody chose them, they are written like those of an average (ADR 0261).
- **Comparing a widget** that uses a formula computes it in both periods, each with its rows, and compares the two figures.
- **The copy the cache keeps** of a formula computed in the source also depends on the type of each column: if one
  changes type, the previous copy is of no use.
- **An agent with "solo cifras resumidas" receives no formulas.** That level delivers a figure only if behind it there is a minimum of
  rows (ADR 0271), and that is known by counting those of the group. A formula breaks that count: `SUM(IF([parcela] = "X", [kilos], 0))` comes out of
  a group of a thousand rows and says the value of a single one, and `TOTAL` repeats it in all the groups. It is also given away by whether the calculation
  fails or not. That is why it is rejected before computing it (`agent_output_formula`) and it is told what to ask for instead: the sums,
  the averages and the counts, with which it does the calculation. Nor does the engine accept a formula together with a minimum of rows,
  wherever it comes from. An agent that receives rows does use them, with the permissions of whoever asks.
  **Proposal for later**: opening those that only combine aggregations without a condition of their own group
  (`(SUM([venta]) - SUM([costo])) / SUM([venta])`), with each aggregation counted against the minimum before computing. They say no more than
  those same loose figures, which the agent already receives. What carries a condition inside the aggregation, `TOTAL` or `RUNNING` would stay
  closed.

## What remains known

- **A dataset with a row policy on a hidden column, published without its saved columns**: on a table that does not fit,
  the formula fails with `access_policy_not_applicable`, because the type of the column is not known. It fails closed. It is fixed
  by publishing it with its columns.
- **A `FLOAT` column of MySQL or MariaDB** stores 1.1 as 1.10000002384. Summarized in the source, what is stored is added up, and
  on the server what the database shows on reading it. The same happens with the usual sums (ADR 0226), without formulas.
- **With how many decimals an exact calculation of MySQL or MariaDB is written, if nobody chose them.** The figure is the same, but
  summarized in the database it may come out `57468` and on the server `57468.0000`: on removing the padding it is not known how many zeros were the
  column's. It is set by choosing the decimals of the field.

## Parts

1. The document, the check and the engine (`core` and `query`).
2. The app routes and the formula text in the widget.
3. `COMPARED` and `CHANGE`, in the PR that follows ([ADR 0283](0283-comparing-periods-inside-a-formula.md)).
4. The editor with help is task 27.

## Alternatives ruled out

- **A separate list of formulas** in the shape. It would force repeating the rules of names, of order and of
  slots that the calculated fields already have, and deciding which goes first.
- **Saving the text.** ADR 0228 already ruled it out: it would have to be read each time and a change in the writing would break pages.
- **Removing ratio, share and running total.** They remain valid: changing them would touch saved pages that nobody asked to change.
