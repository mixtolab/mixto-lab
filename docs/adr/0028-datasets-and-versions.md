# 0028. Datasets and their versions

Phase and task: F1 · 12

Date: 2026-11-18. Status: the builder's proposal, reviewed in another session on the same day
(see "Changes from the review"). Task 12 of F1. What is marked as a proposal was not asked for.

The request: the dataset and version tables, with draft and published, comparing versions and going back
to an earlier one. It is done when publishing a version changes what a reader sees and leaves another
editor's draft intact.

## Decision

- **Three tables** (migration 0010): `dataset` (the record), `dataset_version` (a saved version) and
  `dataset_draft` (a person's draft). The plan asked for the first two; the third is a proposal (see
  below).
- **A version never changes.** A database trigger rejects every `UPDATE`, every direct `DELETE` and
  `TRUNCATE`; a version only goes away with its dataset, through cascading delete (the same technique as
  `audit_log`, ADR 0011). The only column that can change is the author, which is left empty when that
  person is deleted. The number goes up by one per dataset and is never repeated: the service locks the
  dataset's row when saving or publishing.
- **The dataset points to its published version** (`published_version_id`), with a composite foreign key
  that requires it to be a version of the same dataset. Publishing is moving that pointer and nothing
  else. Going back to an earlier version is publishing it again; the audit marks it with
  `rollback: true`.
- **The draft belongs to one person.** It is the only mutable thing. It starts from the published
  version (or the last version, or empty), only its owner sees and changes it, and publishing another
  person's version does not touch it. `base_version_id` says which version it started from, and the
  service says whether another one has been published since (`publishedChanged`) and whether the draft
  differs from its base (`dirty`).
- **Saving a version freezes the draft of whoever saves.** With `publish` it publishes it in the same
  transaction. A draft equal to its base does not create another identical version.
- **What is saved with the text is a `dataset-definition` document** (schema version 1, ADR 0005): the
  declared parameters and the columns of the last measured result. Parameters: `text`, `number`,
  `boolean`, `date`, `date_range`, `list` and `choice`, each with a name (`{{nombre}}`), label, required
  flag, default value and validation according to its type. The names `user`, `workspace` and `now` are
  reserved for context variables. What a plain schema cannot express (names that must not repeat, a
  default that does not fit its type, a minimum greater than the maximum) is checked by
  `checkDatasetDefinition` when a version is saved. The draft accepts a half-finished definition,
  because it is saved while being written.
- **Each version records which connector it was written with** (`connector_id`, `connector_version`), to
  detect queries that a connector update could break (the plan's data model). If the connector is not
  installed, the version is left empty.
- **Comparing** (`compareDatasetContents`, a pure function in `core`): text lines removed and added;
  parameters added, removed, changed (with the fields) and reordered; columns added, removed, retyped
  and reordered. Any pair of version, published and one's own draft can be compared. `identical` is
  exact (same text and same definition, including order) and is not inferred from the summary: "there
  are unsaved changes" and "do not repeat an identical version" depend on it.
- **Permissions.** Everything requires `query.edit` on the dataset, read again from the database on each
  call. There is no permission to view without editing: a reader sees results, not queries. The
  permission to run belongs to task 9.
- **Deleting a dataset's connection is blocked** (no action on delete, not `RESTRICT`: that way deleting
  the whole space, which takes both, still works). The dataset is moved to another connection with
  `updateDataset`. `deleteConnection` returns `conflict` with `reason: in_use` and how many datasets use
  it.
- **Audit:** `dataset.created`, `dataset.updated`, `dataset.deleted`, `dataset.version_saved` and
  `dataset.published`, with text in both languages.
- **For the engine:** `resolveDataset` is the first step of task 9: it returns the text, parameters,
  connection and number of the published version or of the requester's draft. It does not ask for the
  permission to run, but it does require the requester to be currently a member of the dataset's space:
  a query's text never crosses from one space to another.

## Proposals (they were not asked for)

- **The `dataset_draft` table.** The plan names two tables, but asks for a draft that "only the editor"
  sees and that another editor does not lose when someone else publishes. A mutable working copy per
  person, cascading when the person is deleted, is the simplest thing that meets this. The total number
  of F1 tables goes from seven to eight.
- **`revision` on the draft**: two tabs of the same person do not overwrite each other without warning
  (`stale_draft`).
- **A version identical to its base is not created.**
- **Folder as text** (`Ventas/Mensual`, up to four levels), with no folders table. Names are unique
  within a folder, ignoring case. Folders ignore case too: `Ventas` and `ventas` are the same, and the
  folder list merges them.
- **Search** by name, description and the text of the current query (the published one's or, failing
  that, the last version's) plus the searcher's draft.
- **Permanent deletion**, with its versions. If something uses the dataset, it asks for confirmation and
  says what uses it; who uses a dataset is reported by the phases that consume it
  (`DatasetUsageProvider`). Today, nothing does.
- **`listConnectionChoices`**: an editor picks a connection without being able to see its configuration
  (`connection.manage` still belongs to the administrator).
- **Alignment with the engine**: the parameter type names (`choice`), `previous` in a relative range
  (the preceding period of equal length) and the absence of regular expressions in text validation come
  from an agreement with task 8: an expression written by an editor and evaluated against a value sent
  by someone else makes it possible to freeze the server.

## What it costs

- One draft per person and dataset stays saved even if never used; there is no cleanup.
- The datasets of a connection being deleted have to be moved one by one.
- When comparing very long texts (more than about 2,000 different lines on each side), it says the text
  changed but not where.
- The list returns up to 1,000 datasets and does not say whether any were left out.
- Someone publishing from a draft that started from an old version leaves behind what another person
  published in between. Nothing is lost (the version remains and can be compared or restored) and the
  draft warns of it with `publishedChanged`, but the service does not prevent it.
- Text search scans the versions with `ilike`; with thousands of datasets it will need indexing.

## For the tasks that follow

- **Tasks 8 (parser) and 9 (engine).** They use `DatasetParameter` and `checkDatasetDefinition` from
  `@mixto/core`, and `resolveDataset` as the "resolve" step. In a query a range is used as
  `{{nombre.from}}` and `{{nombre.to}}`; a missing value takes the default, and an explicit `null` means
  "no value" (the `[[ ]]` block is omitted).
- **Task 13 (editor).** It uses this service as is; the routes call it and do not bypass it.
- **Task 14 (result schema).** It adds per-column settings in a version 2 of `dataset-definition` with
  its conversion (ADR 0005): label, format and whether it is a dimension or a measure.
- **Task 10 (cache).** The cache policy and the dataset's own limits arrive as new columns on `dataset`,
  with their migration.
- **F2 (pages).** It supplies its `DatasetUsageProvider` and writes the deletion warning.

## Changes from the review

Cold review in another session (2026-11-18), with the plan's reviewer model.

**On `dataset_draft` (eight tables instead of seven): accepted.** The task's condition speaks of
"another editor's" draft, that is, there is more than one draft per dataset. Keeping them as rows of
`dataset_version` would force that table to stop being immutable and to skip version numbers. A
separate, mutable table with one row per person is the simplest thing that meets the condition, and it
lets the database itself guarantee that a version does not change. The plan still has to be updated to
say eight tables.

Fixed failures, each with a test that fails with the previous code:

- **A person who had saved a version could not be deleted.** The database empties the author when the
  person is deleted, and the trigger rejected that change. It is the same failure that migration 0003
  fixed in `audit_log`. Migration 0010 was edited in place, because it had not reached `main` yet.
- **Changing only the column order did not count as a change**, and two columns with the same name were
  compared as one. The draft came out "unchanged", could not be saved as a version, and restoring
  another version overwrote it without warning. Now `identical` is exact, the summary says whether the
  columns were reordered, and duplicate columns are counted separately.
- **`resolveDataset` handed the published version to anyone**, including someone from another space who
  knew the id. Now it requires membership in the dataset's space, and checks that before looking, so
  that it cannot be used to find out whether an id exists.
- **Deleting a connection with datasets came out as an internal failure.** Now it is `conflict` with
  `reason: in_use`.
- **Restoring a version and saving the draft at the same time** could both succeed without warning and
  with the same revision number. Restoring now takes the draft's lock, like the others. Also, a draft
  written by a newer version of the app is no longer overwritten with `force` (rule of ADR 0005).
- **Requesting a dataset scanned the space's whole list** (up to 1,000) and answered "does not exist"
  for those beyond that cap, even right after creating them. Now it reads only the requested one. The
  list no longer runs one query per draft.
- A non-text value in the description, folder or note, and a non-numeric list cap, came out as an
  internal failure. Now they are invalid data.
- `checkDatasetDefinition` now only accepts a "last N days" default that fits within the parameter's
  maximum number of days.

- The folder list showed a folder written with different capitalization twice, although for unique names
  it counts as one. Now it merges them.

Unchanged after review: the `dataset-definition` document meets ADR 0005 (plain schema, frozen copy,
examples, schema version also required by the database, and a newer version is neither opened nor
overwritten); everything goes through `can` with the actor read again; each change is audited in its
transaction; version numbers do not repeat under simultaneous saves.

Left open, for whoever it concerns:

- **Task 13 (editor).** Warn before publishing when `publishedChanged` is true, and handle `in_use` when
  deleting a connection. The comparison summary now includes `columns.reordered`.
- **Task 14 (result schema).** A source can return an unnamed column; today's schema requires at least
  one character.
- A folder written two ways (`Ventas` and `ventas`) is saved as each person wrote it. The editor's tree
  has to merge them ignoring case, as the list does.
- The list does not warn when it truncates at its cap, and names and folders that look the same but use
  a different Unicode form (precomposed or combining accent) count as different.

## How it is tested

- `datasets.test.ts` in `apps/web` (36 tests): creating, names and folders, permissions (reader, another
  space, a changed role), per-person draft and revision, numbered versions, numbers not repeated under
  two simultaneous saves, **publishing without touching another editor's draft**, going back to a
  version, restoring without overwriting changes, comparing, searching, deleting with and without
  confirmation and deleting the space.
- `datasets.test.ts` in `core` (21) and the document contract tests with the frozen copy and two
  examples.
- `schema.test.ts` in `db`: foreign keys, immutable version, `TRUNCATE`, deleting the author, published
  version of the same dataset, one draft per person and cascades.

## Note of 2026-11-26: pages contribute their uses

The first `DatasetUsageProvider` is that of pages (ADR 0159). It also receives whoever asks,
so as not to deliver the name of a page to whoever cannot see it.
