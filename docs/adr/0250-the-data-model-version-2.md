# 0250. The data model, version 2: formula measures and the date of the rate

Phase and task: F3 · 23

Date: 2026-12-27. Status: built, not reviewed. F3 task 23. It applies ADR
[0225](0225-data-model-contract.md) and [0228](0228-formula-language-contract.md) (contracts,
approved by the team) and follows [0227](0227-data-model-schema.md). It changes none of their
decisions. What is marked as **proposal** was not asked for.

## What changes in the document

- **A measure can be a formula.** `value: { kind: "formula", formula, currency? }`. The formula is the
  structure of ADR 0228, never a text. The measure does not say its table: it can join two fact ones, and from
  which one each aggregation is seen comes out of the columns it names.
- **`rates.dateUsed`**, optional: with which date of each row its rate is looked up when the question breaks down by another.
  `default`, that of its table, which is what holds if not said; `asked`, the one the question asks for. It is the choice
  that ADR 0237 left for this version. The engine reads it from the model and no longer receives it apart.
- **From 1 to 2 nothing changes.** All that is new is optional: the conversion returns the same.

The frozen shape (`data-model.v2.json`) says only the structure. The caps of a formula are looked at before the
schema, without walking it, and then it is looked at that it can be written and read back the same.

## What is checked

With the document alone (`validateDataModel`): that each name exists, that there are no cycles, that each aggregation is seen
from a single table (`many_to_many`, `ambiguous_path`), that a snapshot says how it is put together over time, and that it does not
use page variables.

With the datasets (`checkDataModelDatasets`): types, levels, currencies and units. Each problem brings the path of the
piece that fails (`/measures/margen/value/formula/args/0`). A measure that uses another with problems comes out as
`broken_measure`: the real problem goes only once, where it is.

## Decisions

1. **The currency of a formula.** A column of amounts that names its currency (ADR 0223) keeps it.
   `value.currency` says in which the others are: a fixed one, that of the workspace or the one another column brings. Without
   it that of the workspace is taken and the warning `currency_not_declared` comes out, the same as in a measure that aggregates a column.
   If it says it and no column takes it, it is rejected (`currency_not_used`): normally what is missing is marking the column as
   an amount in its dataset, and without that several currencies would be added up as if they were a number.
2. **The currency that changes per row** (ADR 0228, point 7.5) is followed as part of the currency. An amount like that is not
   added up or compared with a written number, save zero.
3. **With rates in the model, a total is not joined with a written number**, even if today it is in a fixed currency:
   the question may ask for it in another and the number would stay in the previous one. Inside the aggregation it can, because
   the result of the row is converted. For the same reason, two totals in different currencies are joined: they arrive
   converted. If the question does not ask for a currency, whoever computes has to reject it (`mixed_units`).
4. **A breakdown of `TOTAL` is a dimension of the model**, not a column: `TOTAL([venta], [zona])`. It is what a
   question is broken down by. On reading the text of a model formula that name was taken for a measure and there was no
   way of writing it; it was fixed.
5. **Proposal: the format.** The currency and the unit come out of the formula and are not repeated in `format`. `unit` gives
   a name to what does not have one (units per stock: `vueltas`), and from then on it holds for whoever uses it. Asking for an
   amount as a percentage, or for a quantity as an amount, is rejected.
6. **Own entry points**: `@mixto/core/data-model` and `@mixto/query/model`. The model now brings the whole formula
   language, and neither the browser nor the threads that draw charts use it. The index of each package does not load them.
7. **What is already saved** ([ADR 0239](0239-saving-publishing-and-verifying-the-model.md)) is opened, edited and published the same.
   A saved version is not rewritten: it stays at 1 and is converted on reading it. What is saved from now on stays at 2.
   Saving without changes does not create a version, and a verified mark does not fall because of the change of shape. On a
   formula measure depends everything of the measures it uses, and the dimensions of its `TOTAL`s.

## What not yet

There is no screen for writing a formula measure. Computing it belongs to the engine:
[ADR 0251](0251-the-engine-computes-formula-measures.md).

For whoever follows:

- What each person can see of a formula measure comes out of `expandFormula(...).names`, with the measures in
  between, not of the columns it names itself.
- Renaming a measure changes the formulas that use it (point 7.8): it belongs to the editor, which saves the two together.

## Assumptions, and what happens if they fail

- **That `workspaceCurrency` reaches the check.** Without it, an amount nobody names counts as another currency and is not
  joined with any: too much is rejected, never too little.
- **That the rates exist for the two currencies** the data say: what could not be converted comes out in the warning
  `rate_missing`, as today.
