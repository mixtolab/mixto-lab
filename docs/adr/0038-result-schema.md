# 0038. Result schema, per-column adjustments and change warning

Date: 2026-11-18. Status: the builder's proposal. Task 14 of F1. What is marked as a proposal
was not asked for.

What was asked: saving the result's schema, letting each column be adjusted and warning when the
schema changes. It is finished when changing a column in the source marks the dataset and
names the column. Also, ADR 0028 asked to decide what happens with column names that are empty or
longer than 300 characters, and that the adjustments (label, format, dimension or measure) come in as
version 2 of `dataset-definition` with its conversion.

## Decision

- **`dataset-definition` goes to version 2** (ADR 0005). Each column keeps its `name` and its
  `type` (the source's) and adds: `label` (label, empty = the name is shown), `format`
  (`number`, `percent`, `currency`, `date`, `datetime` or empty = according to the type), `decimals` (from 0
  to 10, or empty) and `role` (`dimension` or `measure`). The conversion from 1 to 2 leaves the
  columns without adjustments, with the role the type gives: numbers are measures and everything else,
  dimensions. Parameters do not change. The frozen copy of version 1 stays intact, and
  there are examples of both versions and the converted pair (`v1-with-columns` and its pair in 2).
- **Format only says the shape.** The currency, the language and the time zone come from the
  space's configuration when F2 shows the value; nothing is fixed here. A format that does not
  match the type (currency on a text) is not offered, and if the type changes so that it no longer
  matches, the format is removed on measuring again.
  _Note (2026-11-26):_ what writes the value is the format function of ADR 0164.
- **Measuring keeps the adjustments.** On running the draft, the measured columns replace those
  of the definition, but each column that remains (same name, and the same place among those
  called the same) keeps its label, decimals, format and role (`mergeMeasuredColumns`).
- **Empty or too long names** (what ADR 0028 left open): a source can give
  a column without a name, or with one of more than 300 characters, and the saved schema requires between
  1 and 300. Before, the editor saved nothing of that result. Now it is fixed on measuring
  (`normalizeResultColumns`):
  - an empty name, or one of spaces only, becomes `column_<posición>`, with the position from 1. The
    rows go by position, so it is the same column as long as it does not change place;
  - a name of more than 300 characters is cut at 300, without splitting a two-unit character;
  - the other names are not touched (neither spaces nor capitals): the name is the column's
    identity when warning of a change;
  - two columns with the same name are both saved, and are told apart by their appearance;
  - more than 1,000 columns are not saved (as before): the definition keeps those it had;
  - the editor says how many were renamed. The result shown in the grid is not
    changed.
    That the saved name is the fixed one is what avoids a false alarm: the published version
    and the source are compared with the same rule.
- **Schema change warning.** Each time the **published** version of a
  dataset is run, the columns the source delivered (fixed with the rule above) are compared with
  those that version saved (`compareResultSchemas`, pure, in `core`). What counts is what breaks
  whoever consumes the columns, and each change names its column:
  - `removed`: a column the version had is missing;
  - `added`: there is a new column;
  - `retyped`: it remains, with another type (with the type before and now);
  - `moved`: it remains, in another place among those that did not change (rows go by position).
    A rename in the source comes out as `removed` and `added`: it is not guessed. The editor's
    adjustments (label, format, role) do not count.
- **Where it is saved.** New column `dataset.schema_change` (migration 0018), a
  `dataset-schema-change` document with its `schemaVersion` (ADR 0005, with frozen copy and example): the
  version it was compared with, when it was first seen and the list of changes. Repeating the
  same run changes nothing and does not repeat the audit. When the source matches again, the
  mark is removed. The warning is valid only while the version it was compared with is the published one:
  on publishing another, it is ignored until that one is run. The `dataset.schema_changed` action is left
  in the audit log when the warning appears or changes.
- **Only the published one marks.** A draft changes its columns when the editor changes the
  query, and that is not a change of the source. Running the draft marks nothing.
- **Without a reference version there is no warning.** If the published version did not save columns
  (it was never measured), there is nothing to compare with.
- **Who sees it.** Today, whoever edits the dataset: the dataset's summary brings `schemaChange`, and the
  editor shows a warning with each column and, if something consumes the dataset, what it is (the list of
  uses that already existed; today it is empty and F2's pages fill it). There is no need to run anything
  else: the warning stays saved and is seen on opening the dataset.
- **Comparing versions** adds `columns.adjusted`: the columns with another label, format,
  decimals or role, with the name of each field.

## Proposals (they were not asked for)

- **The `decimals` field** and the `percent` format. The plan says "label, common type, format
  (number, currency, percentage, date) and dimension or measure"; decimals are the minimum for
  "number" and "currency" to say something.
- **There is no adjustable "common type".** The type is the one the engine measures; changing it by hand
  would leave a schema that does not match the rows. If F2 needs it, it is a conversion on
  showing, not a change of the saved type.
- **The audit** `dataset.schema_changed`.
- **The name rule** above (the plan asked to decide it).
- **The warning in the dataset's summary** and not in a separate table: it is one document per dataset,
  it is replaced whole and has no history.

## What it costs

- The warning appears when someone runs the published version. While nobody runs it, the
  source may have changed without it being known. The cache (task 10) must keep the columns
  the source delivered so a saved response does not hide the change; and prewarming
  (task 19) is what can run it without anyone asking.
- A rename is seen as a missing column and a new one.
- The columns of a version before 14 start without adjustments; the editor's draft
  completes them on measuring again, and the old version is not rewritten (a version never
  changes).
- Changing a column's format with the version already published requires saving and publishing a
  new version, like any other change.

## For the tasks that follow

- **Task 10 (cache).** What is saved in the cache carries its columns. A response from the
  cache must go through `observeResultSchema` with the columns it saved, or the warning would not
  be updated with saved responses.
- **Task 19 (prewarming).** Running the published version on its own, without anyone
  asking, is what detects the change before a reader sees it.
- **F2 (pages).** It reads `label`, `format`, `decimals` and `role` of the published version's
  columns to offer valid columns to each widget and show their values. It contributes its
  `DatasetUsageProvider`: with it, the warning already lists the affected pages. Showing the warning to
  whoever only looks at a page is F2's decision (today the warning is the editor's).
- **F5 (semantic layer).** `role` is the starting point of metrics and dimensions.
- **Any change to a column's schema** requires a version 3 of `dataset-definition`, its
  conversion and its test, like this one.

## How it is tested

- `dataset-schema.test.ts` in `core`: normalizing names (empty, spaces only, 300 and 450
  characters, an emoji at the cut, repeated, more than 1,000 columns), keeping adjustments on
  measuring, and comparing schemas (removed, new, renamed, type, place, repeated, adjustments).
- `datasets.test.ts` in `core`: the conversion from 1 to 2, and comparing adjustments. The document
  contract tests with the frozen copies of versions 1 and 2 of
  `dataset-definition` and 1 of `dataset-schema-change`, and their examples.
- `dataset-schema.test.ts` in `apps/web`, with the real database and a source whose tables
  change halfway through the test: changing a column marks the dataset and names it, type and place,
  repeating does not duplicate, matching again removes it, the draft does not mark, publishing another version
  hides the warning, and empty or long names give no false alarm.
- `e2e/esquema.spec.ts`: adjusting columns, measuring again without losing them, publishing, changing the
  column in a real Postgres source and seeing the warning with the column's name.

## Changes from the review

Blind review in another session (2026-11-18), with the plan's reviewer model. There were two
variants of the task; this is the chosen one. The condition is met and it had no serious failures.

Fixed, each with a test that fails with the previous code:

- **A warning written by a newer version of the app was overwritten.** Reading it failed, it was taken
  as empty and the following run replaced or deleted it. Now it is not touched (ADR 0005),
  the same as a draft.
- **Marking the dataset changed its modification date**, as if someone had edited it.
  Now the mark does not move it.
- **Moving a column named all those that were shifted.** With a thousand columns, moving the
  last to the start gave a thousand warnings, and they all went to the audit log and the summary. Now those of the
  longest sequence that keeps the order stay put, and only the
  others are named (two columns that swap places give one warning, not two).
- **Decimals were saved without number format** when, on measuring again, the type
  changed and the format was removed. Now they go with it.
- **The route accepted adjustments the screen does not offer**: currency on a text, or decimals without
  number format. `checkDatasetDefinition` rejects them on saving a version
  (`format_mismatch`, `decimals_without_number`).
- **The database did not require the warning's schema version.** Migration 0018 adds
  `dataset_schema_change_check`, like the one the definitions already have. It was edited in place
  because it had not reached `main`.
- Each run of the published one took the dataset's lock even if there was nothing to
  write. Now it looks first without a lock and only takes it to write.

Checked without changes: a dataset saved before this task (published version and draft
in version 1 of the document) opens without changes, compares identical and gives no false alarm; the
warning, the audit and the log carry only column names and types, never values; seeing
the warning asks for `query.edit`, like the whole dataset.

Decided: the plan names "common type" among the per-column adjustments. It is left out, as
this ADR proposes: the engine measures the type, and if the editor changed it, the warning would take it
as a change of the source on each run. If F2 needs to show a number as text, it is
a conversion on showing.

## Note of 26-Nov-2026 (ADR 0176)

Version 3 of `dataset-definition` already exists: it adds the column of each date range. A change
to a column's schema now goes in version 4, with its conversion from 3.
