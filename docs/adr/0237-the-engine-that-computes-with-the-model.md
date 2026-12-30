# 0237. The engine that computes with the data model

Phase and task: F5a · 2

Date: 2026-12-27. Status: built and reviewed cold. F5a task 2. It applies ADR
[0225](0225-data-model-contract.md) (contract, approved by the team),
[0226](0226-large-tables-are-summarized-at-the-source.md) and
[0227](0227-data-model-schema.md). It changes none of their decisions. Here goes what was
left open. What is marked as **proposal** was not asked for.

## What there is

`answerModelQuestion` in `packages/query/src/model/`. It receives the model, the question, the already
resolved datasets, who asks and a function that runs a statement on its source. It does not open connections or read
the configuration database: that, the routes and the screens belong to the following tasks.

## How it computes

1. **Each fact table is aggregated alone.** The measures of the same table, with the same snapshot
   moment and the same currency, go in the same statements. The rest goes apart and is put together in memory by
   the breakdowns. A fact is never joined with another, so rows are not duplicated.
2. **It is grouped with `compilePushdown`** (ADR 0226), over a query the engine builds around
   that of the dataset: the relationships go as `LEFT JOIN`, the rates and the snapshots as subqueries. There is
   no second way of grouping.
3. **The unique key is checked in the same statement that adds up.** If the "one" side repeats the key, or
   two validity periods overlap, it fails with `relation_key_not_unique` naming the relationship. That way the
   many-to-many that appears in the data is also rejected. The code `many_to_many` is not used: the schema
   does not let it be declared.
4. **Before computing only the first and the last value are asked** of the date columns that have
   to be split by zone or converted. If between that query and the sum dates appear outside the range
   (of the row, of a validity period or of its moment), everything is computed again once; if it happens again,
   `data_changed`.
5. **Periods are written without each engine's date functions:** a `CASE` with the limits as
   values of the text, and `CAST(... AS date)`, which is standard. The limits come from the range of step
   4, with a cap of 40,000 periods.
6. **Snapshots are chosen in a separate query**, once per question, and their dates always go
   written in those that follow: a snapshot that arrives in between is not added. The date is the same for
   the whole question; the filters and row permissions are applied afterwards. The day of a snapshot with a time,
   for its rate, is that of the model's zone.
7. **The conversion goes inside the statement:** a table of rates by day, with the last rate that holds
   within the term of the model. A rate repeated on the same day fails; one that is not positive counts
   as missing. The row policy of the rates dataset holds there too.
8. **The currency and the unit of the column count** ([0223](0223-currency-and-unit-per-column.md)). If the
   measure says none, a sum, average, minimum or maximum takes that of the dataset column, and it
   is converted as if the model said it; counting inherits nothing. **Proposal:** if the model and the
   column name different things (two currencies, two units, money and kilos), the figure is not delivered
   (`mixed_units`, with the column): there is no way to know which one holds. A column of amounts that does not name
   its currency does not contradict the one the model declares, which is more precise. Formulas that combine
   measures will have to apply the same rule between them. What the column says comes out only together
   with its figure: if the figure is not delivered, neither are its currency nor its unit, so as not to give away anything of
   a column the requester does not see.

## Permissions

- If the model has some row policy, each table reachable from the fact one with a
  policy that does not let everything be seen limits the figure through the default path and, besides, through the one the
  question uses. Without a default path, all are required (up to 16). The calendar counts through the date.
- If something cannot be limited (an attribute that no policy reaches, without `openTables`, a dataset
  that is missing, too many paths), the measure does not come out and `restricted` is warned.
- The filter is written inside the statement, with its values as parameters. Each statement carries
  `access` and `governed` for whoever runs it.

## What this task decided

- **With which date the rate is taken** when the question asks for another date (`relations`): it is not a fixed
  rule. It is a choice: `default`, that of the table (what holds without saying anything), or
  `asked`, the one the question asks for. In a snapshot, always the snapshot date. It comes from a message of
  the team (27-Dec-2026). **Proposal:** to keep it in the model as a
  choice of whoever builds it. Since version 2 of the document it goes in `rates.dateUsed`, and the engine reads it
  from there ([ADR 0250](0250-the-data-model-version-2.md)).
- **A result cut by a cap is an error** (`truncated_input`), not a partial figure. The warning
  `truncated` of the contract stays unused until the order and the cap are taken to the source.
- **Comparing periods** was left for task 4, which also decides how the answer shows it:
  [ADR 0255](0255-comparing-periods-in-the-model.md).
- **Breaking down by hour cannot be done** (`grain_not_available`): no level of the question asks for it today.

## What falls to whoever calls it

- Passing `access` as `appliedAccess` to `executeQuery`, saving the history and using in the cache
  key the `accessKey` of **all** the datasets of the model (ADR 0225, permissions 7 to 10).
- Not showing whoever asks the text of the statements: the date limits come out of all the
  rows, also of those that person does not see.
- With `governed`, neither delivering nor saving the source's error message.
- Deciding who can ask, and requiring full access to test a draft.

## Assumptions, and what happens if they fail

- **Each statement reads the source at its moment.** If the data changes between two, the figures of two
  tables, the rest row or a warning may be of different moments. Nothing is saved with that.
  Reading everything over one same snapshot of the database asks to change the connector contract.
- **The source understands `LEFT JOIN`, `VALUES`, window functions and standard `CAST`.** One that does not
  returns an error and there is no figure. The engine was tested only against Postgres; the other connectors and the
  saved copies are tested when they are connected to models.
- **The datasets of a statement are in the same place.** If not, `needs_saved_copy`. Since ADR
  [0272](0272-models-read-the-saved-copies.md) that place can also be that of the saved copies.
