# 0227. The data model schema in code

Phase and task: F5a · 1

Date: 2026-12-26. Status: built, not reviewed. F5a task 1. It puts into code points 1 and 2 of
[ADR 0225](0225-data-model-contract.md), which the team approved. Here goes only what that ADR leaves
open and how it was settled; it changes none of its decisions. What is marked as **proposal** was not
asked for.

## What there is

| File of `packages/core/src` | What it does                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------------------- |
| `data-model.ts`             | The `data-model` document version 1 and its two checks, and `dataModelPaths`                       |
| `data-model-question.ts`    | The question and its check against the model; the types of the answer, its warnings and its errors |

- `validateDataModel(raw)` looks at the document alone. Whoever saves calls it.
- `checkDataModelDatasets(modelo, datasets)` looks at it against the datasets it names: columns, types and
  parameters. It is run on saving **and before computing**, because a dataset changes without the
  model changing. The path of each problem says which piece cannot be delivered.
- `validateDataModelQuestion(raw, modelo)` reads a question and checks that everything it names exists.

The problems come out with path and reason, as in a page (ADR 0151). There are no database tables, routes
or screens: they belong to tasks 2, 3 and 5.

## Decisions

1. **The pieces go in maps by name.** Two cannot have the same name and the path of a problem names
   them (`/relations/venta_sucursal/cardinality`). Measures, dimensions and the common date share
   names, because one orders by any of them; relationships and other dates too, because they are asked for in the
   same place.
2. **The common date is `time.dimension`.** Breaking down by it uses the `date` of each table, and so the sale and
   a monthly target fall in the same month. Any date column (the opening of a
   branch) is a dimension with `date`, and also accepts levels.
3. **Zone, start of the week and of the year are mandatory in `time`,** and are not taken from the workspace on
   asking: changing the workspace would move figures of a published model. The editor proposes them. The
   currency can be that of the workspace, because ADR 0225 says so.
4. **Which path holds.** `dataModelPaths` writes rule 3 of ADR 0225. With a single path between two
   tables, that one. With several, the one that goes entirely through marked relationships; a stretch that is in all the
   paths needs no mark. If not one is left, `ambiguous`, with two paths for naming them. It does not
   enumerate paths: in a model with 99 steps of three relationships each it would not finish.
5. **The doubt is rejected on saving only where the question cannot settle it:** the column of another table
   that a measure uses, or the branch currency. In a dimension it is settled on asking, with
   `relations`, so the model is saved.
6. **A sum only uses columns of its own table.** Adding one of another table (the header freight
   from the lines) would repeat it for each row. `count_distinct`, `min` and `max` do not change if a value
   is repeated, and can use another table (`columnTable`).
7. **The currency of a row** comes from a list of up to three columns, in order, and an optional fixed
   fallback: that of the row and, if missing, that of its branch. Without any, the row is left without a currency and it is warned of.
8. **One does not join by an approximate number (`float`) or a text with a number.** Two calculations of the same thing
   differ in the last digit and the row would be left "without data". Integer with decimal yes.
9. **"Changes type" means that the new type no longer serves for that use.** From integer to decimal a
   sum still comes out; to text, no.
10. **A column of the answer has a single currency.** Without a chosen currency, a measure with three
    currencies arrives in three columns of the same name. Nobody can add them up without meaning to.
11. **Every date column says how it is read,** also those of a validity period (`validity.kind`, for its
    two ends) and that of the rates (`rates.dateKind`). The same column cannot be `local` in one
    place and `instant` in another, and one of each is not joined: almost no row would fit. A
    `datetime` column that is used as a date without anyone saying it is rejected (`date_kind_required`)
    in a dimension, a minimum or a maximum, a calendar level, or in a relationship whose other
    side does say it.
12. **The zone goes by its name, never as an offset.** `+05:30` knows nothing of time changes, and Postgres
    reads its sign the other way round: the rows would fall on another day.
13. **A snapshot is reached with its date, from any side.** A `one_to_one` relationship is walked in
    both directions, so it asks for the snapshot date also when the snapshot is the origin.
14. **Filters carry `value`,** as in the shape of a widget. The example of ADR 0225 writes
    `values`, but its text orders using the widget names. `compare` is also the widget's, which
    includes naming a rule of the workspace.

**Proposals.** A calendar can bring levels of its own (a season), and a table can have that
detail. The warning `currency_not_declared`: the column is an amount and the measure does not say its currency.
Label and description on each piece, which the agent reads afterwards. The caps (100 tables, 300
relationships, 1,000 dimensions, 1,000 measures).

## The formula

It is left out of version 1 (F3 task 23). `value.kind` today is only `aggregate`; version 2 adds
`formula` with a conversion that touches nothing saved. A test does it with an invented version 2:
it opens a document of today without changing any measure.

## Assumptions, and what happens if they fail

- **That an `instant` bring its zone** is not seen in the column type, which is `datetime` in both
  cases. The compiler looks at it with the values (`date_type_mismatch`): it is not delivered.
- **The time zone** is checked against those the machine that saves knows. If another does not know it,
  reading it fails with `invalid_timezone`; it does not use another.

## For the tasks that follow

- **Task 2 (compiler).** It uses `dataModelPaths` for the default path; the one `relations` asks for is
  built by the compiler. Permissions count all relationships, with or without a mark (ADR 0225, point 4),
  so there `dataModelPaths` **is not enough**. They also count the link with the calendar, which goes through
  the date and not through a relationship, and the rate lookup. It runs `checkDataModelDatasets` before computing.
  It checks with the data what is not seen here: unique keys, validity periods that do not overlap, calendar
  levels that contain each other. It has yet to decide: with which date the rate is taken when the question
  asks for another date (`relations`), and how the answer distinguishes the figure of the compared period and its
  change, which today have no place in `DataModelAnswerColumn`. A `min` or `max` over yes/no is
  valid, and Postgres has no `max(boolean)`.
- **Task 3 (metrics) and 5 (editor).** A published model is immutable and is saved with
  `serializeDataModel`. That a dataset uses variables of the person is looked at in the text of its query.
  Changing `openTables` asks for `data_access.manage` and stays in the audit. An open table is named
  by its name in the model: changing its `datasetId`, or removing the only path that limited it,
  leaves the exception set on something else and has to ask for the same permission.
- **Version 2 (formulas).** A formula can join two fact tables (ADR 0228), so its measure does not
  carry `table`. The test of the invented version 2 already goes that way.
- **Currency and unit per column (ADR 0223).** When it is in main, warn if that of the measure does not fit
  that of its column.
- **Task 6 (widgets).** The question has default values, so it cannot go as is inside the
  page document (ADR 0005): there it is saved already read.
- **A fact table without a date of its own** (lines whose date is in the header) is not broken down by the
  common date: its dataset has to bring it. A snapshot does not admit `otherDates`.
