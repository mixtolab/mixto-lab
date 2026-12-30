# 0091. Queryable API connector: loading a resource into the store, querying it and refreshing it by hand

Phase and task: F1

Date: 2026-11-21. Status: accepted, reviewed. Task 28 of F1 (N3). It touches sensitive
routes (`apps/web/src/server/query-run.ts`, `packages/platform/src/materialization/service.ts` and
its test, and `packages/core/schemas/`, with the new frozen schema) and carries its own review.
It also changes a test that watches the secrets (`connection-boundary.test.ts`): see "Secrets".
It brings a migration (0032). Anything marked as a proposal was not requested. The review changed
three things (the origin is checked before changing the table, a refresh does not overwrite what changed
while it waited, and every read has a deadline): see "Changes from the review".

What was asked: a resource of the reference API is loaded into the materialization store by the same
path the other family (files) already uses, is queried with SQL from a dataset with the same
permissions and row filters, and is refreshed by hand with its route and its button. A refresh that fails
leaves the previous load whole. The connection's secrets do not come out. Nothing specific to the API on
the screen or in the engine: what changes by connector is said by the connector. It is finished
when a resource of the reference API is loaded, queried with SQL from a dataset and
refreshed by hand, with tests against the simulated source and an end-to-end walkthrough.

## Decision

### 1. The engine does not change: every source that is not SQL is queried on the store

`sourceOf` (`query-run.ts`) rejected what was not `sql` or `tabular`. Now, every connection that
is not of the SQL family goes to the materialization store (`kind: "store"`), without naming `api`. From
there on it is the usual: the same engine, the same limits, the access decision per
dataset, the cache's fingerprint (`storeStamp`, which is computed by `kind === "store"`, not by the
family) and the isolated read-only session (ADR 0033 and 0064). Without a store, a source that is not
SQL still answers `not_a_query_source`.

`store-conversion.ts` (the conversion of the previous format, ADR 0064) still looks only at the
`tabular` family: an API connection arrived when each connection already had its tables and never had tables
in the space's place. Only its comment changed.

### 2. Which connectors load resources (`readsByOptions`)

A connection loads resources through the screen and the new routes if its connector **is not SQL, does
not receive uploaded files (`resource.upload`) and does not declare `catalog`**: what is read is said by the
`read` options (`manifest.resource.fields`), like an API's path. A connector with a catalog
needs to choose a resource from it; that screen is another task's (23, spreadsheets), and this one is not
offered halfway. It comes only from the manifest: no field had to be added, the connector contract
does not change.

### 3. Where how it was read is noted: `materialization.resource_load`

To refresh by hand one has to know with which options and types the table was loaded. A files
table saves it in `file_upload.load` (its origin is the uploaded file); an API one has no such
row. The column `materialization.resource_load` was added (migration 0032, `jsonb`, empty by
default) with the `resource-load` document (version 1, ADR 0005): `{ settingsVersion, options,
typeOverrides }`.

- **It goes with the data it describes, except in one window.** `materialize` writes it in the same
  `update` that leaves the row `ready` with its columns, its row count and its time. A load that
  fails does not touch it: the previous table keeps its previous origin. A database constraint requires
  there to be a finished load to describe (`materialization_resource_load_check`). The window
  is in "What this assumes" and was closed in another change (ADR 0069, "The accounting step on loading"):
  the row becomes `ready` in the transaction in which the store changes the table.
- **On refreshing it is converted or fails closed.** It is read with `readStoredResourceOptions` (the
  connector contract, ADR 0066): a `settingsVersion` newer than the connector's, a broken
  conversion or options that no longer match the fields give `validation_failed` with its reason
  (`newer_version`, `missing_version`, `invalid_fields`), a conversion that fails is an
  `internal` error with reason `upgrade_failed` (it is the connector's, not of what was written), and a document of a
  schema version this version does not know, `unreadable_resource_load`. The screen says the
  same of all ("load it again"). In no case is anything asked of the source or the table touched. After a refresh that goes well, what is noted is left in today's version.
- The resource's options **are not secret** (the manifest marks what is secret, and only a
  connection field is): they are saved readable and the screen shows them for "Change and load
  again". The API's "Fixed parameters" field already warns that a key does not go there.

### 4. Routes and service (`apps/web/src/server/resource-load.ts`)

The same rules as files, without a path of its own for the API:

| Route                                | What it does                                                                                                                            |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `GET .../connections/[id]/resources` | The connection's tables, with how each was read, and the caps.                                                                          |
| `POST .../resources/preview`         | How it would be read with some options: columns with their type and the first 20 rows. It loads nothing.                                |
| `POST .../resources/load`            | Loads the resource into the chosen table (name, options, types). Response by lines (`application/x-ndjson`), the same as a file's load. |
| `POST .../tables/[tableId]/refresh`  | Refreshes by hand with what is noted. It receives nothing else. The same response by lines.                                             |
| `DELETE .../tables/[tableId]`        | The route that already existed; now it serves every connection that keeps tables in the store, not only the files ones.                 |

Since the review, `POST .../resources/load` replaces a table that already exists only if the body
says which (`replaces`): see "Changes from the review", point 4.

`file-load-stream.ts` was split into `loadAsStream` (files) and `streamLoad` (any load that
reports its progress); the two new routes use the second. An API's progress does not know how much is left:
`total: 0`, and the screen's bar is indeterminate, with the rows read so far.

**Permissions.** Everything asks for `connection.manage` and, besides, seeing all rows
(`assertFullConnectionAccess`, ADR 0032), the same as the preview and the load of a file:
administering connections does not exempt from the policies. The preview returns rows; loading and
refreshing copy into a table a dataset with a policy may be reading, and its error says what
the source brought. Refreshing also asks for it even though it receives no new options: what changes is the
content of the table the datasets read. What is queried afterwards goes through `runQuery` and its
access decision, with nothing of its own. A connection being removed (ADR 0056) does not load or
refresh (`not_found`); the database prevents it too.

### 5. Caps and expiry

- **Rows:** `MATERIALIZATION_MAX_ROWS`, asking for one row more (`maxRows + 1`) so that the store
  knows it went over and not that it just arrived. Going over is `limit_exceeded` and leaves no cut table.
- **Bytes read from the source (proposal):** `UPLOAD_MAX_MB`, a file's ceiling. A source
  that does not run queries does not charge per read, and what is copied weighs the same as a file with
  the same rows; no new configuration variable was added. The API connector counts the
  bytes of each response and stops with an error (`limit_exceeded`), never with a table half
  done. Leaving it without a cap was not an option: a service that ignores pagination would be read endlessly.
- **Requests and size of each response:** the connector's (`maxPages` of the resource's
  options, 16 MiB per response); going over them is an error, not a silent cut.
- **Deadline:** `MATERIALIZATION_MAX_LOAD_MS` (50 minutes), and taking over an abandoned load after an
  hour (ADR 0033), just as in files. Since the review it runs from when the source is opened, and the
  preview has its own (60 seconds): see "Changes from the review", point 3.
- **Expiry of what is loaded:** today no materialization expires by itself (the lifetime of data
  copies is S15 and task 21 checks it; see "For the tasks that follow"). An API's table
  is a `materialization` row like any other: what is done with the others
  (expiring them with `removeMaterialization`) serves it unchanged. What does expire here is the load
  in progress, with its deadline.

### 6. A refresh that fails leaves the previous load whole

The guarantee is the store's, not the service's: `replaceTable` loads into a separate table and swaps it
for the previous one in a transaction (ADR 0033), so whoever queries sees the previous or the
new one. A read cut at any point (the service answers 500 on the second page,
a value does not fit the type the person confirmed, a cap is exceeded, whoever asked cuts the
request) makes `replaceTable` fail and the previous table is left with its rows, its columns, its
time, its account and its origin. The accounting row is left `failed` with the error (the source's, without
secrets) and without touching `refreshed_at`: the screen says "what had been loaded before is still being
queried". A **first** load that fails leaves no empty table in sight
(`dropEmptyFailure`, the same as files, now exported). The following refresh, with the service
fixed, leaves everything and clears the error. Two refreshes at once: the second receives `conflict` with
reason `loading` and the first goes on. And a refresh that read its options before another load
took the table, or before it was removed, does not go on (`conflict` with reason `changed`, or `not_found`):
see "Changes from the review", point 2.

**What this assumes, and what happens if it fails:**

- **(Closed by another change: the row becomes `ready` inside the transaction of the table change,
  ADR 0069, point 5. What follows is as it was when written.)** That the process does not die just
  between the store changing the table (`replaceTable`) and the accounting
  row becoming `ready` (two transactions, one on each side: the store keeps its tables apart
  from the accounting). If it happens after a "Change and load again", the table is already the new one and
  `resource_load` is still the old one, and the row stays `loading` until the hourly takeover (ADR
  0033). Nothing is lost or corrupted: a following refresh reads again with the previous
  options and leaves table and origin in agreement. The window belongs to the store (`postgres.ts`) and is not closed
  here; a store that changes the table and the accounting in a single transaction would close it. **The
  review classified it as serious and it stays open:** the row describes another load than the table, and the
  requested change is reverted without warning. See "Changes from the review", at the end. (Today it is
  fixed.)
- That the service does not repeat the connection's key in the data it delivers. Rows are the source's
  data and are not touched (ADR 0024): what the vault cleans are errors, messages, the
  log and reports. If a service returned the key in a field, it would be left in the table
  like any other value, and whoever sees all rows would see it. It is the same rule as for an SQL
  source.
- That the service gives the same while being read. An API that changes between page and page can give
  a table that never existed in the service (a repeated row, a skipped one). What was there is not lost or
  corrupted; the new table is the complete read that was made. The connector already cuts
  repeated pages and cursor cycles. A consistent read belongs to the service.
- That the connector does not return fewer rows without warning. The caps (rows, bytes, requests) are
  errors. A connector that cuts silently would leave an incomplete table with its origin intact;
  the conformance suite already requires the opposite and it is looked at in each connector's review.
- That columns are inferred from the first page (the API connector does so). A field that
  appears only later is a connector error and not a null column. That is why the screen asks
  to see how it would be read and confirm the types before loading, and the refresh repeats those types. If
  the service stops sending a field that had been confirmed, the column goes on with nulls and nothing
  fails: a dataset that names it receives nulls instead of breaking (tested).

### 7. Secrets

The load and the preview open the session through `openConnectionSession` (the vault, ADR 0024):
the connector arrives wrapped and everything it says is cleaned of the connection's secrets. The
key does not come out through a route, an error, the accounting row (`materialization.error`), the audit, the
history or the log. It was tested with the reference API (the service repeats the credential in the
body of its errors) and with a fake connector that repeats its key in the message, the source's
message and the cause of what fails, with the control that without the vault it does repeat it. What the vault does not touch are rows and
column names: they are the source's data (ADR 0024), and here the same holds (see "What this
assumes").
`connection-boundary.test.ts` adds `resource-load.ts` to the modules that open the vault and read a
cursor, and checks by reading the code that each point where it opens the source comes after
`assertFullConnectionAccess` (the preview) or whoever calls it (`copyResource`, which is not
exported).

### 8. Screen

A connection whose connector loads resources by options shows `ResourcesPanel`: its tables (with
status, rows, columns, time, and the buttons Refresh, Change and load again, View columns and
Remove) and the form to load another (name, the manifest's options, seeing how it would be read
with the columns and their types, and loading with its progress and its cancel button). Changing an option
invalidates what was seen: nothing is loaded that was not previewed with those options. No text is
written in a component (keys `resources.*` in es and en) and the colors come from the theme. The two
shared pieces (`OptionField` and `PreviewTables`) were extracted from `file-preview.tsx`; the
files screen looks and is tested the same.

## Proposals (not requested)

- Asking for `connection.manage` and seeing all rows also to refresh.
- Capping the bytes read with `UPLOAD_MAX_MB` and not adding a new variable.
- That a connection with a catalog does not offer this screen (`readsByOptions`).
- A preview of 20 rows before loading, and requiring it: the load button waits until it has been
  seen with the current options.
- That the name of an already loaded table not be changed from "Change and load again".
- `source_fingerprint` is left empty: what changes in an API is its content, and the cache is already
  invalidated with `load_id` and `refreshed_at`. A digest of the content would cost serializing all the
  rows and is not needed today.

## For the tasks that follow

- **Scheduled refresh (F4):** call `refreshResource` with the actor of whoever scheduled it, read
  again on each run, like prewarming (ADR 0043). It already does everything that has to be taken care of
  (full access, cap, conflict with another load, previous table intact if it fails). A long
  load in a deployment without a server of its own (serverless) lives as long as the request, like
  one of files: for loads of minutes it has to be launched as a background job.
- **22 and 23 (remote file, online spreadsheet):** 23 needs to choose a resource from a catalog;
  `readsByOptions` is false for it on purpose. Its path is this one (`materialize` with
  `resourceLoad`), adding the resource to what is noted in a version 2 of the
  `resource-load` document (with its conversion and its test).
- **21 (expiry, S15):** expiring a table is `removeMaterialization`; it serves the API ones without
  changes. Also check that removing an API connection with tables takes them (tested here).
- **Whoever adds a connector that reads by options:** writes no screen or route. Declares their
  `resource.fields`, does not declare `catalog` or `upload`, and passes the conformance suite.
- **A connector with `resource.upload` and `catalog` at once** is not covered by any screen today.

## How it is tested

- `apps/web/src/server/resource-load.test.ts` (28 tests, against the simulated source of the
  reference API, the real database and store): loading, flattened columns, querying with SQL
  from a dataset, progress, preview, permissions (who does not administer, who does not see all
  rows, a files connection), row filters before and after refreshing, the dataset's cache
  after refreshing, a 500 on the second page, a type that does not fit on a later page,
  canceling halfway, two refreshes at once, going over the row and byte caps, more
  pages than the maximum, what is noted that cannot be read (without touching the source), the origin that does not
  exist, the response by lines, secrets in every output, and removing the table and the
  connection. Each defense was removed by hand one at a time and some test failed.
- `packages/platform/src/materialization/service.test.ts`: the origin goes with the data it describes.
- `packages/core`: the `resource-load` document (frozen schema, example).
- `connection-boundary.test.ts`, `connector-form.test.ts` and `lib/resource-api.test.ts`.
- Walkthrough `e2e/recurso-api.spec.ts`: loading with the form, querying from the editor, changing
  the service's data and refreshing, breaking a page and seeing that the table stays, changing the
  load, not seeing the key, phone and removing.

## Changes from the review (2026-11-21)

Another session reviewed the task from scratch, before it went into main, looking for failures. It found five
serious ones. It fixed four, each with tests that fail without the fix (the fourth had been given
as minor; the orchestrator raised it to serious). The fifth, the window this ADR left as an
assumption, stayed open then: it is at the end of this section, and it is now closed.

1. **The origin was checked after changing the table (serious).** `materialize` built the
   `resource-load` document when the store had already put the new table. If the document could not
   be saved, the load failed there: the table was already the new one and the row stayed `loading`
   for an hour, with the columns, the count and the origin of the previous table, without being able to be refreshed
   or removed. It was entering the window of "What this assumes" without any process dying.
   With the reference API it cannot be reached (its text fields have the default cap, a thousand
   characters, the same as the document's), but the contract lets a connector declare a `maxLength`
   of up to 100,000, and with it any path of more than a thousand characters broke the load halfway.
   Now `materialize` checks the document before taking the name, and `copyResource`
   before asking the source for anything: it is rejected with `validation_failed` (`kind: resource-load`),
   the screen says the options are not good, and the table and its row do not change. A connector with
   fields longer than a thousand characters still cannot load with them: it stays as a minor one
   (raising the document's cap in a version 2, or capping `maxLength` in resource fields).

2. **A refresh overwrote what changed while it waited for the source (serious).** `refreshResource`
   read from the row with which options to load and only took the name after opening the source and
   receiving the first page. Between the two things a whole load fits. The test of "two
   refreshes at once" crossed the second when the first already had the name; the earlier crossing
   was not covered:
   - A "Change and load again" that finished in that time was reverted: the refresh
     loaded with the previous options and left the table and origin as they were, without warning
     anyone. Whoever changed the load had seen their change finish well.
   - Removing the table in that time was useless: the refresh created it again, with another row.

   It was a fix that only worked if two things did not happen at once. Now whoever refreshes tells
   `materialize` which row they read (`replaces: { id, loadId }`), and taking the name
   checks it with the row locked: if the row is gone, `not_found`; if another load took it
   since then (every load changes its number on taking it, also one that fails), `conflict`
   with reason `changed`. A load with `replaces` never creates the row. The screen says the
   table changed and reads it again (`resources.errors.changed`, es and en). Loading with the form
   does not use it: there the person gives the options they want, they are not read from the row.

3. **Before taking the name there was no deadline, and the preview had none (serious).** A load's
   deadline (`MATERIALIZATION_MAX_LOAD_MS`) is set by `materialize` and only reaches the
   store; opening the source and asking for the first page happen before. The preview does not go through
   `materialize`. The `timeoutMs` delivered to the connector is enforced by the caller, cutting
   the signal (contract), and nobody cut it. The network gate's deadline is of inactivity: a
   service that sends its headers and then drips the body never fires it. With such a
   service, the preview and the load waited endlessly, with the connection to the service open,
   while someone went on waiting for the response; a refresh without a request behind it (the
   scheduled one of F4, which this ADR orders to call `refreshResource`) never finished. Now:
   - The preview has `RESOURCE_PREVIEW_TIMEOUT_MS` (60 s, like reading a catalog).
   - A load's `MATERIALIZATION_MAX_LOAD_MS` counts from when it opens the source, not from when it takes
     the name.
   - The deadline does not depend on the connector heeding the cancellation: when it is reached, waiting
     stops, and a session or result that arrives late is closed.
   - It expires with a source error of class `timeout`. If it expires halfway through a load, the row is
     left `failed` and the previous table intact, as with any other failure.

   The deadlines and their clock can be changed in `ResourceDeps.timeouts`, for the tests: they expire
   the deadline once the source has already stopped answering, instead of racing milliseconds.

4. **A new load silently replaced an existing table (serious).** Loading a resource with the name of an
   already loaded table replaced it just because the name matched: the table and its origin were gone,
   and the datasets reading it went on to read something else. The new-load form gave no warning. The
   review had initially rated it minor; it is data loss that nobody asked for. File loads had the same
   gap (where, in addition, the file that fed the table was deleted), and the fix fits on the same path,
   so it was closed in both:
   - The server decides when taking the name. A load is either for a new table (`onlyNew`) or says which
     table it replaces (`replaces`, its id); nothing is ever replaced just by matching a name. If the
     load is new and the name already belongs to a loaded table of the connection, `materialize` answers
     `conflict` with reason `table_exists` and which one it is (`tableId`), with the row locked: two
     concurrent new loads do not overwrite each other.
   - `loadTargetOf` (`files.ts`), used by `loadUpload` and `loadResource`, also checks this before
     reading anything: the source is not asked for a page, and the file is not read, only to then be
     refused. With `replaces`, the table has to exist in the connection (`not_found`) and have the same
     name as the one being loaded (`other_table`): a load does not rename a table.
   - A row that never finished a load (a first one that failed or was abandoned) has no table to lose,
     and a new load takes it over as before.
   - The routes `POST .../resources/load` and `POST .../files/[uploadId]/load` accept `replaces` in the
     body. Without it, the load is for a new table.
   - Both screens show the clash and offer "Replace
     the table" or "Choose another name". "Change and load again" and "Load again" already say which
     table they replace: the person chose that table. In files, if the name is changed in "Load again",
     the load is for a new table.

   It changes what point 4 of the decision and ADR 0040 said ("if the table exists, it replaces it"): it
   replaces it atomically, but only if the request says which one.

Proposals from the review (nobody asked for them): the preview's 60 seconds; the reason `changed` and
its on-screen text; having a load with `replaces` answer `not_found` if the table was removed, instead
of creating it again; and not counting a row that never finished a load as an existing table.

**What held up.** These were attacked and could not be broken:

- The permissions (non-administrators, people who do not see all rows, checked before asking anything of
  the source) and the dataset's row filters before and after refreshing. The full-access check in
  `refreshResource` and the one-row-over-the-cap check were removed by hand, and their tests failed.
- The estimate and the history (task 30) over an API dataset: the store does not estimate, so nobody
  receives numbers; in the history, someone the filter removes rows from is not given the figures of
  other people's runs. A test was left in place.
- Secrets: the connector never copies a response body into an error, and what it says goes through the
  vault. No way out was found.
- Migration 0032: it runs on a database with materializations in each state (loading, ready,
  failed with and without data), the schema does not drift from it and the constraint rejects an origin without
  a finished load, one that is not a document and one without a version.
- The caps (rows, bytes, requests, 16 MiB per response) and pagination that goes round in circles.
- Nothing names the API in the engine or the screen.

**The window was closed in another change** (ADR 0069, "The accounting step on loading"); what follows
is what the review of task 28 found.

**The window stayed open, and it was serious (one serious finding open).** It predates this task: it
happens the same way in main with file tables, and this task extends it to API ones and adds the origin
(`resource_load`). It was provoked by preventing `materialize`'s second transaction from running after a
"Change and load again", which leaves this state:

1. The store holds the new table, complete (another resource, other columns). Never half done or mixed,
   and no row is lost.
2. The row stays `loading` with the columns, the count, the time and the origin of the previous one: it
   describes a different load from the one being queried.
3. For an hour it cannot be refreshed or removed (`conflict`, `loading`), and the connection's
   cache is not used.
4. After the hour, the refresh reads again with the noted origin, the previous one: the change the
   person asked for is reverted without warning.

Whoever queries does not receive wrong values: the store's session takes the columns and their types
from the actual table (the database catalog and the query result), not from the row. What stays wrong is
what the accounting says (the connection screen: columns, rows, time and origin) and what the next
refresh does.

The robust fix is to mark the row `ready` inside the transaction in which `replaceTable` changes the
table, with an accounting step like the one `dropTable` already has (ADR 0069). It touches `postgres.ts`
(currently owned by another change, and two threads do not edit the same file), `types.ts` and
`service.ts`: by the orchestrator's decision it was not done here, and it went to another pending item
(fixed afterwards: see the note at the end of this section). The reproduction was left in
`service.test.ts`, skipped (`it.skip`: "si lo que sigue al cambio de tabla no corre, la fila y la tabla
dicen lo mismo"): at the time it failed, and the `skip` is removed with the fix.

**Note of 27-Dec-2026:** it is already fixed: the row is marked ready inside the transaction that changes the
table, and the `service.test.ts` test is no longer skipped.
