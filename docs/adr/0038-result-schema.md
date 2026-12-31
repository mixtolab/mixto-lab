# 0038. Result schema, per-column adjustments and change warning

Phase and task: F1 · 14

Date: 2026-11-18. Status: the builder's proposal. Task 14 of F1. Anything marked as a proposal was not
requested.

The request: saving the result's schema, letting each column be adjusted and warning when the schema
changes. It is done when changing a column in the source flags the dataset and names the column. Also,
ADR 0028 asked to decide what happens with column names that are empty or longer than 300 characters,
and for the adjustments (label, format, dimension or measure) to come in as version 2 of
`dataset-definition` with its conversion.

## Decision

- **`dataset-definition` moves to version 2** (ADR 0005). Each column keeps its `name` and `type` (the
  source's) and adds: `label` (empty = the name is shown), `format` (`number`, `percent`, `currency`,
  `date`, `datetime` or empty = according to the type), `decimals` (0 to 10, or empty) and `role`
  (`dimension` or `measure`). The conversion from 1 to 2 leaves columns without adjustments, with the
  role given by the type: numbers are measures and everything else dimensions. Parameters do not change.
  The frozen copy of version 1 stays intact, and there are examples of both versions and the converted
  pair (`v1-with-columns` and its counterpart in 2).
- **Format only says the shape.** Currency, language and time zone come from the space's configuration
  when F2 displays the value; nothing is fixed here. A format that does not match the type (currency on
  a text) is not offered, and if the type changes so that it no longer matches, the format is removed
  when measuring again. _Note (2026-11-26):_ the value is written by ADR 0164's format function.
- **Measuring keeps the adjustments.** When the draft is run, the measured columns replace those of the
  definition, but each column that remains (same name, and same position among those with that name)
  keeps its label, decimals, format and role (`mergeMeasuredColumns`).
- **Empty or too long names** (what ADR 0028 left open): a source can return a column with no name, or
  with one longer than 300 characters, while the saved schema requires between 1 and 300. Before, the
  editor saved nothing from such a result. Now it is fixed at measuring time (`normalizeResultColumns`):
  - an empty name, or one of only spaces, becomes `column_<posición>`, with positions from 1. Rows go by
    position, so it is the same column as long as it does not move;
  - a name longer than 300 characters is cut at 300, without splitting a two-unit character;
  - other names are not touched (neither spaces nor case): the name is the column's identity when
    warning of a change;
  - two columns with the same name are both saved, and told apart by order of appearance;
  - more than 1,000 columns are not saved (as before): the definition keeps the ones it had;
  - the editor says how many were renamed. The result shown in the grid is not changed. Saving the fixed
    name is what avoids false alarms: the published version and the source are compared under the same
    rule.
- **Schema change warning.** Every time a dataset's **published** version is run, the columns the source
  returned (fixed with the rule above) are compared with those that version saved
  (`compareResultSchemas`, pure, in `core`). What counts is what breaks consumers of the columns, and
  each change names its column:
  - `removed`: a column the version had is missing;
  - `added`: there is a new column;
  - `retyped`: still there, with another type (with the old and new types);
  - `moved`: still there, in a different position relative to the unchanged ones (rows go by position).
    A rename in the source comes out as `removed` plus `added`: it is not guessed. The editor's
    adjustments (label, format, role) do not count.
- **Where it is saved.** A new column `dataset.schema_change` (migration 0018), a
  `dataset-schema-change` document with its `schemaVersion` (ADR 0005, with frozen copy and example):
  the version compared against, when it was first seen and the list of changes. Repeating the same run
  changes nothing and does not repeat the audit. When the source matches again, the mark is removed. The
  warning is valid only while the compared version is the published one: once another is published, it
  is ignored until that one is run. The `dataset.schema_changed` action is recorded in the audit log
  when the warning appears or changes.
- **Only the published version marks.** A draft changes its columns when the editor changes the query,
  and that is not a change in the source. Running the draft marks nothing.
- **Without a reference version there is no warning.** If the published version saved no columns (it was
  never measured), there is nothing to compare with.
- **Who sees it.** Today, whoever edits the dataset: the dataset summary includes `schemaChange`, and
  the editor shows a warning with each column and, if something consumes the dataset, what it is (the
  list of uses that already existed; today it is empty and F2's pages fill it). Nothing else needs to be
  run: the warning stays saved and is seen when the dataset is opened.
- **Comparing versions** adds `columns.adjusted`: the columns with a different label, format, decimals
  or role, with the name of each field.

## Proposals (not requested)

- **The `decimals` field** and the `percent` format. The plan says "label, common type, format (number,
  currency, percentage, date) and dimension or measure"; decimals are the minimum for "number" and
  "currency" to mean something.
- **There is no adjustable "common type".** The type is the one the engine measures; changing it by hand
  would leave a schema that does not match the rows. If F2 needs it, it is a conversion at display time,
  not a change to the saved type.
- **The audit entry** `dataset.schema_changed`.
- **The naming rule** above (the plan asked for it to be decided).
- **The warning in the dataset summary** rather than in a separate table: it is one document per
  dataset, replaced whole, with no history.

## What it costs

- The warning appears when someone runs the published version. While nobody runs it, the source may have
  changed without anyone knowing. The cache (task 10) must keep the columns the source returned so that
  a saved response does not hide the change; and prewarming (task 19) is what can run it without anyone
  asking.
- A rename shows up as one missing column and one new one.
- The columns of a pre-task-14 version start without adjustments; the editor's draft fills them in when
  measuring again, and the old version is not rewritten (a version never changes).
- Changing a column's format once the version is published requires saving and publishing a new version,
  like any other change.

## For the tasks that follow

- **Task 10 (cache).** What is saved in the cache carries its columns. A response from the cache must go
  through `observeResultSchema` with the columns it saved, or the warning would not be updated on cached
  responses.
- **Task 19 (prewarming).** Running the published version on its own, without anyone asking, is what
  detects the change before a reader sees it.
- **F2 (pages).** It reads `label`, `format`, `decimals` and `role` from the published version's columns
  to offer each widget valid columns and display their values. It contributes its
  `DatasetUsageProvider`: with it, the warning already lists the affected pages. Whether to show the
  warning to someone who only views a page is F2's decision (today the warning is the editor's).
- **F5 (semantic layer).** `role` is the starting point for metrics and dimensions.
- **Any change to a column's schema** requires a version 3 of `dataset-definition`, its conversion and
  its test, like this one.

## How it is tested

- `dataset-schema.test.ts` in `core`: normalizing names (empty, only spaces, 300 and 450 characters, an
  emoji at the cut, repeated, more than 1,000 columns), keeping adjustments when measuring, and
  comparing schemas (removed, new, renamed, type, position, repeated, adjustments).
- `datasets.test.ts` in `core`: the conversion from 1 to 2, and comparing adjustments. The document
  contract tests with the frozen copies of versions 1 and 2 of `dataset-definition` and 1 of
  `dataset-schema-change`, and their examples.
- `dataset-schema.test.ts` in `apps/web`, with the real database and a source whose tables change midway
  through the test: changing a column marks the dataset and names it, type and position, repeating does
  not duplicate, matching again removes it, the draft does not mark, publishing another version hides
  the warning, and empty or long names raise no false alarm.
- `e2e/esquema.spec.ts`: adjust columns, measure again without losing the adjustments, publish, change
  the column in a real Postgres source and see the warning with the column's name.

## Changes from the review

Blind review in another session (2026-11-18), with the plan's reviewer model. There were two variants of
the task; this is the chosen one. The condition is met and there were no serious failures.

Fixed, each with a test that fails with the previous code:

- **A warning written by a newer version of the app was overwritten.** Reading it failed, it was treated
  as empty and the next run replaced or deleted it. Now it is not touched (ADR 0005), the same as a
  draft.
- **Marking the dataset changed its modification date**, as if someone had edited it. Now the mark does
  not move it.
- **Moving a column named every column that shifted.** With a thousand columns, moving the last one to
  the start produced a thousand warnings, all of which went to the audit log and the summary. Now the
  columns in the longest sequence that keeps its order stay as they are, and only the others are named
  (two columns that swap places give one warning, not two).
- **Decimals were saved without a number format** when, on measuring again, the type changed and the
  format was removed. Now they are removed with it.
- **The route accepted adjustments the screen does not offer**: currency on a text, or decimals without
  a number format. `checkDatasetDefinition` rejects them when saving a version (`format_mismatch`,
  `decimals_without_number`).
- **The database did not require the warning's schema version.** Migration 0018 adds
  `dataset_schema_change_check`, like the one definitions already have. It was edited in place because
  it had not reached `main`.
- Every run of the published version took the dataset lock even when there was nothing to write. Now it
  looks first without a lock and only takes it to write.

Checked with no changes needed: a dataset saved before this task (published version and draft in version
1 of the document) opens unchanged, compares identical and raises no false alarm; the warning, the audit
and the log carry only column names and types, never values; seeing the warning requires `query.edit`,
like the whole dataset.

Decided: the plan lists "common type" among the per-column adjustments. It is left out, as this ADR
proposes: the engine measures the type, and if the editor changed it, the warning would treat it as a
source change on every run. If F2 needs to show a number as text, that is a conversion at display time.

## Note of 26-Nov-2026 (ADR 0176)

Version 3 of `dataset-definition` already exists: it adds the column of each date range. A change to a
column's schema now goes in version 4, with its conversion from 3.
