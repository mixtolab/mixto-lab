# 0028. Datasets and their versions

Date: 2026-11-18. Status: the builder's proposal, reviewed in another session on the same day
(see "Changes from the review"). Task 12 of F1. What is marked as a proposal was not asked for.

What was asked: the dataset and version tables, with draft and published, comparing versions and
going back to an earlier one. It is finished when publishing a version changes what a reader sees and
leaves another editor's draft intact.

## Decision

- **Three tables** (migration 0010): `dataset` (the record), `dataset_version` (a saved
  version) and `dataset_draft` (a person's draft). The plan asked for the first two; the
  third is a proposal (see below).
- **A version never changes.** A database trigger rejects every `UPDATE`, every direct
  `DELETE` and `TRUNCATE`; it only goes away with its dataset, through cascading delete (the same technique
  as `audit_log`, ADR 0011). The only column that can change is the author, which is left empty
  when that person is deleted. The number grows one by one per dataset and is not repeated: the
  service takes a lock on the dataset's row on saving or publishing.
- **The dataset points to its published version** (`published_version_id`), with a composite
  foreign key that requires it to be a version of the same dataset. Publishing is moving that pointer and
  nothing else. Going back to an earlier version is publishing it again; the audit marks it with
  `rollback: true`.
- **The draft belongs to each person.** It is the only mutable thing. It starts from what is published (or from the last
  version, or from empty), only its owner sees and changes it, and publishing another person's version
  does not touch it. `base_version_id` says which version it started from, and the service says whether since then
  another one was published (`publishedChanged`) and whether the draft differs from its base (`dirty`).
- **Saving a version freezes the draft of whoever saves.** With `publish` it publishes it in the
  same transaction. A draft equal to its base does not create another identical version.
- **What is saved with the text is a `dataset-definition` document** (schema version 1,
  ADR 0005): the declared parameters and the columns of the last measured result. Parameters:
  `text`, `number`, `boolean`, `date`, `date_range`, `list` and `choice`, each with name
  (`{{nombre}}`), label, required, default value and validation according to its type. The
  names `user`, `workspace` and `now` are reserved for context variables. What a
  plain schema cannot say (names that do not repeat, a default that does not fit its type,
  a minimum greater than the maximum) is checked by `checkDatasetDefinition` on saving a version. The
  draft accepts a half-done definition, because it is saved while it is being written.
- **Each version notes which connector it was written with** (`connector_id`, `connector_version`),
  to detect queries a connector update could break (the plan's data
  model). If the connector is not installed, it is left without a version.
- **Comparing** (`compareDatasetContents`, pure function in `core`): lines of the text removed and
  added, parameters added, removed, changed (with the fields) and reordered, and columns
  added, removed, with another type and reordered. Any pair among version,
  published and one's own draft is compared. `identical` is exact (same text and same definition, also
  in order) and is not deduced from the summary: "there are unsaved changes" and "do not repeat
  an identical version" depend on it.
- **Permissions.** Everything asks for `query.edit` on the dataset, read again from the database on each
  call. There is no permission to see without editing: a reader sees results, not queries. The permission
  to run is task 9's.
- **Deleting a dataset's connection is blocked** (no action on delete, not `RESTRICT`: that way
  deleting the whole space, which takes both things, still works). The dataset is
  moved to another connection with `updateDataset`. `deleteConnection` answers `conflict` with
  `reason: in_use` and how many datasets use it.
- **Audit:** `dataset.created`, `dataset.updated`, `dataset.deleted`,
  `dataset.version_saved` and `dataset.published`, with text in both languages.
- **For the engine:** `resolveDataset` is the first step of task 9: it delivers text,
  parameters, connection and number of the published version or of the draft of whoever asks. It does not
  ask for the permission to run, but it does require that whoever asks be today a member of the
  dataset's space: the text of a query never crosses from one space to another.

## Proposals (they were not asked for)

- **The `dataset_draft` table.** The plan names two tables, but asks for a draft that "only whoever
  edits sees" and that another editor does not lose when another person publishes. A working copy
  mutable per person, with cascade on deleting the person, is the simplest thing that meets it. The
  total of F1 tables goes from seven to eight.
- **`revision` in the draft**: two tabs of the same person do not overwrite each other without warning
  (`stale_draft`).
- **A version identical to its base is not created.**
- **Folder as text** (`Ventas/Mensual`, up to four levels), without a folders table. Names
  are not repeated inside a folder, without looking at capitals. Folders do not
  distinguish capitals either: `Ventas` and `ventas` are the same, and the folder list joins them.
- **Search** by name, description and text of the current query (the published one's or,
  if there is none, the last version's) plus the draft of whoever searches.
- **Definitive deletion**, with its versions. If something uses it, it asks for confirmation and says what uses it;
  who uses a dataset is contributed by the phases that consume it (`DatasetUsageProvider`). Today nothing.
- **`listConnectionChoices`**: an editor chooses a connection without being able to see its configuration
  (`connection.manage` is still the administrator's).
- **Aligning with the engine**: the parameter type names (`choice`), `previous` in a relative
  range (previous period of equal length) and the absence of a regular expression in the
  text validation come from an agreement with task 8: an expression written by whoever
  edits and evaluated on a value another person sends allows freezing the server.

## What it costs

- A draft per person and dataset stays saved even if never used; there is no cleanup.
- The datasets of a connection that is deleted have to be moved one by one.
- Comparing with very long texts (more than some 2,000 different lines on each side) says the
  text changed but not where.
- The list delivers up to 1,000 datasets and does not say whether more were left out.
- Whoever publishes from a draft that started from an old version leaves behind what another person
  published in between. Nothing is lost (the version stays and can be compared or returned to) and
  the draft warns of it with `publishedChanged`, but the service does not prevent it.
- Search by text walks the versions with `ilike`; for thousands of datasets it will have to be
  indexed.

## For the tasks that follow

- **Task 8 (parser) and 9 (engine).** They use `DatasetParameter` and `checkDatasetDefinition` of
  `@mixto/core`, and `resolveDataset` as the "resolve" step. In the query a range is used as
  `{{nombre.from}}` and `{{nombre.to}}`; a value that does not come takes the default, and an explicit
  `null` is "without value" (the `[[ ]]` block is omitted).
- **Task 13 (editor).** It uses this service as is; the routes call it, they do not bypass it.
- **Task 14 (result schema).** It adds per-column adjustments with a version 2 of
  `dataset-definition` and its conversion (ADR 0005): label, format and whether it is dimension or measure.
- **Task 10 (cache).** The cache policy and the dataset's own limits arrive as
  new columns of `dataset`, with their migration.
- **F2 (pages).** It contributes its `DatasetUsageProvider` and writes the deletion warning.

## Changes from the review

Cold review in another session (2026-11-18), with the plan's reviewer model.

**About `dataset_draft` (eight tables instead of seven): it is accepted.** The task's condition
speaks of the draft "of another editor", that is, there is more than one draft per dataset. Keeping them
as rows of `dataset_version` would force that table to stop being immutable and to skip
version numbers. A separate table, mutable and with one row per person, is the simplest that
meets it, and lets the database make sure on its own that a version does not change. The plan still has to be updated to say eight
tables.

Fixed failures, each with a test that fails with the previous code:

- **A person who had saved a version could not be deleted.** The database leaves the
  author empty on deleting the person, and the trigger rejected that change. It is the same failure that
  migration 0003 fixed in `audit_log`. Migration 0010 was edited in place, because it has not
  reached `main` yet.
- **Changing only the order of the columns did not count as a change**, and two columns with the same
  name were compared as one. The draft came out "without changes", could not be saved as a
  version and restoring another version overwrote it without warning. Now `identical` is exact, the
  summary says whether the columns changed order and repeated columns are counted separately.
- **`resolveDataset` delivered what was published to anyone**, also to someone of another space
  who knew the id. Now it requires being a member of the dataset's space, and asks before
  looking, so that it does not serve to know whether an id exists.
- **Deleting a connection with datasets came out as an internal failure.** Now it is `conflict` with
  `reason: in_use`.
- **Restoring a version and saving the draft at once** could both pass without warning and with
  the same revision number. Restoring now takes the draft's lock, like the others.
  Besides, a draft written by a newer version of the app is no longer overwritten with `force`
  (rule of ADR 0005).
- **Asking for a dataset walked the complete list of the space** (up to 1,000) and answered "does not
  exist" for those left after that cap, also right after creating it. Now it reads
  only the one asked for. The list no longer does one query for each draft.
- A value that is not text in the description, the folder or the note, and a list cap that is not
  a number, came out as internal failure. Now they are invalid data.
- `checkDatasetDefinition` now accepts only a "last N days" default that fits in the
  parameter's maximum of days.

- The folder list showed twice a folder written with different capitals, although
  for non-repeated names it counts as a single one. Now it joins them.

Without changes after reviewing: the `dataset-definition` document meets ADR 0005 (plain schema,
frozen copy, examples, schema version also required by the database, and a newer
version is neither opened nor overwritten); everything goes through `can` with the actor read again; each change audits
in its transaction; version numbers are not repeated with simultaneous saves.

Left open, for whoever it concerns:

- **Task 13 (editor).** Warn before publishing when `publishedChanged` is true, and
  handle `in_use` on deleting a connection. The compare summary now brings `columns.reordered`.
- **Task 14 (result schema).** A source can give a column without a name; today's
  schema asks for at least one character.
- A folder written two ways (`Ventas` and `ventas`) is saved as each one wrote
  it. The editor's tree has to join them without looking at capitals, as the list does.
- The list does not warn when it cuts at its cap, and names and folders that look the same but
  are written with another Unicode form (composed or separate accent) count as different.

## How it is tested

- `datasets.test.ts` in `apps/web` (36 tests): creating, names and folders, permissions (reader,
  another space, a role that changed), draft per person and revision, numbered versions, numbers
  not repeated with two simultaneous saves, **publishing without touching another editor's draft**,
  going back to a version, restoring without overwriting changes, comparing, search, deleting with and without
  confirmation and deleting the space.
- `datasets.test.ts` in `core` (21) and the document contract tests with the frozen
  copy and two examples.
- `schema.test.ts` in `db`: foreign keys, immutable version, `TRUNCATE`, deleting the author,
  published of the same dataset, one draft per person and cascades.

## Note of 2026-11-26: pages contribute their uses

The first `DatasetUsageProvider` is that of pages (ADR 0159). It also receives whoever asks,
so as not to deliver the name of a page to whoever cannot see it.
