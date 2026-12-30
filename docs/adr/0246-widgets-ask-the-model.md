# 0246. Widgets ask the model

Phase and task: F5a · 6

Date: 2026-12-27. Status: proposed. It builds F5a task 6 on ADR 0225, 0237 and 0239. It changes
the page document (version 2), which is a contract: it is marked as **proposal** until it is
approved.

## Context

A metric is a measure of a published model. The same metric has to give the same figure in a
widget, on exploring and in an answer, and the widgets that already exist have to stay the same.

## Decision

1. **A single door.** `askDataModel` answers a question about what is published of a model. It is used by
   the route `POST /api/w/[slug]/models/[modelId]/query` and the data of a page. Each statement of the
   engine runs through `runQuery`, like any query: connection limits, turn, history and
   read confirmation. The statement already carries the policies written inside; they are not applied
   again. With a policy involved, the source's message goes only to whoever sees the whole
   connection.
2. **The page document, version 2.** The page declares `models` (alias → id), like `datasets`
   (always present, empty if there are none: the changes to the page, ADR 0257, ask for it that way), and
   a widget can have `modelData` instead of `data`: measures, breakdowns (`by`), filters (with a fixed
   value or one from a variable), relationships, currency, order, cap and slots. `data` does not change: the
   conversion from 1 only adds `models: {}`.
3. **Who sees what.** Asking directly asks for `query.edit` on each dataset of the model. Through a published
   page that declares the model `page.view` is enough, as with its datasets (ADR 0183). In both
   cases the policy of each dataset is applied to whoever asks. Whoever saves or publishes a page
   with a model has to be able to read each dataset of what is published of the model.
4. **Publishing a page checks the question** against what is published of the model: that it exist, that it have
   a published version and that it name measures, dimensions and levels it has. A model that a
   published page uses is not deleted.
5. **What is particular about the figure is said on the widget** (rows without a currency, missing rates,
   permissions that trim). Only the codes travel.
6. **In the editor, a model is one more source.** The gallery offers the published models next to
   the datasets; in each slot metrics and breakdowns are chosen, and for dates, how often. How
   to add up is not chosen. It is offered only to the types that ask for metrics and for which one result is enough.
7. **Each table of the model builds its query.** Two tables can read the same dataset with different
   values of a parameter; the engine now asks for the query per table and not only per dataset.

8. **The answer says how each column is written.** The format and the decimals are those of the
   model and, in what the model does not say, those of the dataset column (a sum, an average, a
   minimum, a maximum or a breakdown). The widget copies them, the same as with a dataset.

9. **A widget does not compare periods yet.** A metric with `COMPARED` or `CHANGE` (ADR 0255) is not
   offered in the editor, and publishing a page that names it rejects it: it would come out empty.

## What is assumed

- **Publishing the model authorizes its changes.** If another version of the model is published, the pages
  show the new definition without being published again, also if the measure comes to read another dataset.
  Publishing a model already asks for full access to its connections. If the new one no longer has something a
  widget asks for, that widget shows an error and the others continue.

## The saved comparison rules

A question to a model can compare with a named rule of the workspace (ADR 0162 and 0255). Whoever
answers reads it, and the own calendar of the rule is read with the permissions of whoever asks,
along the same path as in the comparison of a dataset. Widgets do not ask to compare yet: today
it only arrives through the questions route.

## What is left pending

- **Without cache.** What belongs to a model goes to the source on each opening. Saving it asks for a key with the
  access decision of all the datasets that go in and their versions.
- **Several currencies in a widget.** Without a chosen currency, a measure with several arrives in several columns
  and the widget does not draw it: one has to be chosen in its binding.
- Comparing periods (task 4), additional shapes (totals apart) and choosing the measure with a
  variable.
- From the editor, filters, order or cap are not yet set on a model widget: they are written
  in the page's code.
