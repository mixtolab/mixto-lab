# 0040. Reference of the files family, with upload screen

Phase and task: F1 · 17

Date: 2026-11-18. Status: the builder's proposal, reviewed (see "Changes from the review", at the end).
**The team approved the extension of ADR 0032 on 18-Nov-2026** (see "Data access" and "For the team").
The rest of "For the team" remains to be decided. Task 17 of F1. Anything marked as a proposal was not
requested.

> **Note (ADR 0064).** The extension no longer applies: the team later chose the alternative. Each files
> connection has its schema and its role in the store, its access is measured on its own and
> `connectionsSharingData` no longer exists. What this ADR says about "a files connection sees the others"
> applies to the previous format.

The request: the reference implementation of the files family, with its upload screen: upload a file,
see progress, choose headers and types where applicable and see clear errors, in es and en, usable on a
phone. It is done when a file of a million rows is loaded and queried with SQL, with a test, and when
the conformance suite passes by command. It is built on top of the materialization store (ADR 0033)
without changing its contract.

## Decision

### A connector that only reads, and an app that orchestrates it

`@mixto/connector-files` (`packages/connector-files`, id `files`) belongs to the `tabular` family. It
does not go out to the network, saves nothing and does not see the database: it receives the content on
each read (the contract's `upload`) and delivers rows in batches, with each column's type. It is
registered in a single place in the app (`server/connectors.ts`).

| Part             | Value                                                                         |
| ---------------- | ----------------------------------------------------------------------------- |
| Connection       | No fields: there is no server or credential. The form only asks for the name. |
| Resource         | `delimiter`, `header`, `encoding`, `decimalSeparator`, `nullText`             |
| Upload           | `csv`, `tsv`, `txt`                                                           |
| Capabilities     | `streaming`, `cancel`                                                         |
| Requirements     | None                                                                          |
| Does not declare | `catalog`: the loaded tables are kept by the app, not the connector           |

Who does what:

- **The connector** reads the CSV as it arrives (without holding the whole file in memory), works out
  the types and converts each value to the single form of its type.
- **The app** (`server/files.ts`) saves the file, loads it with `materialize` (ADR 0033) and keeps track
  of it. None of this lives in the connector.
- **The engine** queries the loaded table. `runQuery` opens `store.openSession` when the connection
  belongs to the `tabular` family, and passes `store.dialect` and `store.capabilities` to
  `executeQuery`. The rest of the nine steps stays the same: limits, read-only filter, access decision.

### Uploading in parts

A file is uploaded in 4 MB parts, each in its own request (`PUT .../parts/<n>`). This way:

- the upload progress is real, byte by byte;
- no request is ever large, and it works where a platform limits body size;
- neither the browser nor the server holds the whole file in memory during upload;
- the installation's file store (disk or S3, ADR 0012) is used as is, without touching its contract.

The sequence: `POST .../files` announces name and size and answers how many parts there are; each part
has to weigh exactly what it should (that way nothing can be missing); `POST .../complete` checks that
all are there, computes the fingerprint (`sha256`) and leaves the file ready. The parts live in
`uploads/<espacio>/<subida>/part-000000.bin` and the bookkeeping in the `file_upload` table (migration
0023).

The file is kept as long as the table it fed exists: that way it can be loaded again with other options
without uploading it again. A file that never finished uploading or was not loaded is deleted after 24
hours, when another is uploaded to the same connection (scheduled cleanup arrives with task 19).

### Types are looked at in the whole file, and the person confirms them

The preview (`POST .../preview`) asks the connector for the first 20 rows, and to determine each
column's type the connector walks **the whole** file, not a sample: a value appearing in row one million
must not break the load afterwards. A million rows of five columns takes 0.6 seconds.

A type is inferred only if all of the column's values meet it: `boolean` (`true` or `false`), `integer`
(up to 18 digits, without leading zeros), `decimal`, `date` (`AAAA-MM-DD`), `datetime` (with or without
a zone, not mixed) and `time`; everything else is `text`. A code like `007` stays text, and a 25-digit
integer stays decimal: nothing is lost. `float`, `json` and `binary` are not inferred: a person chooses
them.

A well-formed number that does not fit as a decimal (more than a thousand digits, or an exponent that
would produce them) stays text.

The preview is a sample: a text longer than 500 characters arrives cut, with an ellipsis. Nothing is
truncated on load.

The person sees each column's type and can change it. On load, the screen sends the type of **all**
columns in `typeOverrides`: the connector no longer infers anything, walks the file a single time, and
exactly what was seen is loaded. If a value does not fit its type, the load fails with the row and
column (`row 3, column "monto" cannot be read as integer`, never the value) and the person chooses
another type.

Empty values: unquoted and empty is `null`; quoted and empty (`""`) is an empty string in `text` and
`binary`, and `null` in the others. A text the person chooses (`NA`, `-`) is read as empty for any type.

### Names

- **Columns** are cleaned in the connector so the store accepts them: no control characters, no leading
  or trailing spaces, at most 63 bytes without splitting a character, and empty and repeated ones get a
  name of their own (`column_3`, `ventas_2`). Without a header they are named `column_1`, `column_2`.
  What the store rejects because it belongs to the database (`xmin`, `ctid`...) fails on load with
  `invalid_columns` and does not leave an empty table behind.
- **The table** name is written without quotes: lowercase, digits and underscore, not starting with a
  digit or with `pg_`, and not a SQL reserved word (`order` would give an error and `user` would
  silently return something else). One is proposed from the file name (`Ventas de mayo.csv` →
  `ventas_de_mayo`, `user.csv` → `t_user`). Each space has its own names: another connection cannot take
  someone else's (`table_taken`).

### Loading, with its progress

`POST .../load` answers with one line of JSON per progress step (`application/x-ndjson`): `progress`
(phase, bytes read from the file, rows loaded), and at the end `done` with the table or `error` with the
source's class and detail. It saves nothing between requests, so it works the same with several
instances or in serverless. What fails before starting (permission, name, file) comes out like any other
route, with its code; what fails afterwards, as the last line.

If the requester cuts the request, the load is canceled and the previous table stays as it was. A first
load that fails leaves no empty table behind: whoever was loading already got the error. A load that
fails on a table with data leaves the data, with its error.

### Data access: a files connection sees the others

> No longer so since ADR 0064: each connection sees only its own tables and is measured on its own.

A session on the store sees **all** the space's tables, not only those of one connection. With ADR
0032's per-connection access, someone who sees a whole files connection without policies could have
read, with free SQL or with a dataset they publish, the table of another files connection that does have
them. This was tried: it happened.

Now `connectionAccess` (in `server/data-access.ts`) measures a connection whose connector is not of the
`sql` family (today, the files ones) against the datasets of all the space's connections of that type,
not only its own. The connector's family decides this, not whether it currently has tables: a newly
created connection also reaches the others. It works the same for free SQL, publishing, moving and
deleting, which use the same function. A file's preview also requires it (`assertFullConnectionAccess`):
it shows rows, and managing connections does not exempt anyone from a policy. Loading a file requires it
too (added by the review): a saved file is a copy of its table's rows, and someone who loaded it over
another table could read it through an open dataset. A connection of the `sql` family is still measured
on its own. **This extends a contract the team approved** (ADR 0032): the team itself approved the
extension on 18-Nov-2026 (all the files connections of a space count as a single one for access, and
loading requires seeing everything); ADR 0032 notes it in "Approved extension: files (task 17)".

### The conformance suite: no credential and no network

The suite required a wrong credential (`wrongCredential`) and an unreachable server (`unreachable`). A
files connector has neither. Now the test source may omit them, but only if the connector has no secret
fields (`wrong_credential`) or does not declare `outbound_network` (`unreachable`); otherwise, the check
fails. With this, the files connector passes 9 checks and skips 13, each with its reason. It goes into
ADR 0023 as a change to the suite, without touching the connector contract.

### Deleting a connection

`deleteConnection` first checks that no dataset uses it and no table is being loaded; only then does it
remove its tables from the store and the parts of its files, and finally it deletes the connection. If
something prevents it, nothing is removed.

## Proposals (not requested)

- Uploading in parts instead of in a single request.
- Looking at the whole file to infer types, and sending the confirmed types on load.
- The load response as progress lines.
- The read options `decimalSeparator` (decimal comma) and `nullText`, and the `windows-1252` encoding.
- Extending data access to the connections that share the store.
- Making `wrongCredential` and `unreachable` optional in the suite, under the two conditions.
- The caps `UPLOAD_MAX_MB` (200) and `MATERIALIZATION_MAX_ROWS` (5,000,000) in configuration.
- The `file-load` document (with its schema version): how each file was read last time, so it can be
  loaded again the same way.

## What it costs

- **Excel is not included.** The plan names it ("CSV and Excel"), but reading an `.xlsx` requires
  opening a zip, reading large XML and deciding what is a date from the cell format: either a new
  dependency or a reader of our own, and that decision is the team's. `upload.extensions` lists only
  what is actually read (`csv`, `tsv`, `txt`).
- **Dates are ISO.** `31/12/2031` stays text. A day-month-year order as a resource option fits without
  touching the contract.
- **No file encryption of its own.** The parts stay in the installation's file store like any other file
  (encryption at rest is that store's).
- **Cells are saved as they come.** One starting with `=` or `+` is not touched; whoever exports to a
  spreadsheet (F4) has to escape them.
- **One part and one batch in memory at a time**, not the file. But the file store delivers each part
  whole (`get`): 4 MB per read. A batch is 5,000 rows or 8 MB of text, whichever comes first, and a row
  has at most 1,000 values (the width of the widest table). Since another change the 8 MB are measured
  twice, against the converted value and against the file text, and a single row cannot exceed 8 MB
  either ([ADR 0055](0055-batches-bounded-by-the-converted-value.md)).
- **The preview reads the whole file** to infer types. With 200 MB that is some 3 seconds; with a larger
  file, more. It happens on every "Update the preview".
- **An interrupted upload** leaves its parts behind until the 24 hours are up.
- **A part that arrives just as the upload is closing** can be saved without being included in the
  fingerprint, and one that arrives just as it is discarded is left ownerless in the file store. This
  comes from reading the code (the state is checked without locking the row); it was not provoked with a
  test. Only someone who manages the connection can do it, with two simultaneous requests. It is fixed
  by locking the upload's row while the part is saved; it goes with task 19's cleanup.
- **No cap on uploads per connection or per person** (task 24): each weighs at most `UPLOAD_MAX_MB`, but
  many can be announced.
- **In the preview, the error does not include the source's detail** (what to try); on load, it does.
- **The source's error is in English** (`row 3, column "monto"…`): the contract says the original
  message is the source's. The screen shows it to whoever manages the connection, under a text in their
  language saying what class of error it is.
- **The store table** inherits what task 16 has: the names and sizes of the space's tables are visible
  from the database catalog, the data is not.

## For the tasks that follow

- **22 (remote file) and 23 (online spreadsheet):** get the rows with their connector and call
  `materialize` the same way `loadUpload` does. If they read from outside, the connector carries
  `outbound_network` and asks `context.network` for the network. The upload screen comes from the
  manifest: if the connector does not declare `resource.upload`, another is needed (to choose the folder
  or sheet).
- **19 (retention):** clean up old uploads through the queue instead of when another is uploaded; and
  the `materialization` error message saves the source's (which names row and column, not values; since
  the review, not even when the database is what rejects the value).
- **11 (queue):** a several-minute load is today a long request with its progress. With the queue, the
  response would be the load's number and progress would be read from it.
- **24 (limits):** a cap on tables and bytes per space in the store, and on files uploaded per person.
- **F4 (scheduled refresh):** the file and its options (`file_upload.load`) are already saved. A new
  file is another upload to the same table. Since task 28's review (ADR 0091, "Changes from the review",
  point 4), loading over an existing table requires saying so: the load sends the id of the table it
  replaces (`replaces`); without it, and with the name of an already loaded table, it answers `conflict`
  with reason `table_exists` and the screen offers to replace it or choose another name.

## How it is tested

- **The done condition** (`apps/web/src/server/files-million.test.ts`): a made-up CSV of a million rows
  and five columns (43.4 MB) is uploaded in parts, previewed, loaded into the store with its isolated
  role and queried with the engine: count, group with sum by region, filter by date, one row by id, and
  the installation's row cap. Results are compared with what is computed outside; times are printed. The
  same, over HTTP against the built app, in `e2e/archivos.spec.ts`.
- **The conformance suite by command:**
  `pnpm conformance packages/connector-files/src/testing/harness.ts#filesHarness`, also in CI.
- **The connector** (`packages/connector-files`, 47 tests): the CSV reader cut at any point, the
  delimiter, the types in each case, the names, the encodings, values that do not fit, the limits,
  canceling, speed and files built to cause harm (millions of columns, enormous rows, numbers that do
  not fit).
- **The service** (`files.test.ts`, 31 tests, with the real database and store): upload, rejections,
  permissions, another connection or another space, failing loads, replace, cancel, remove, delete the
  connection, table names, and the progress response.
- **Access** (`files-access.test.ts`, 9 tests): a person who sees the north cannot read the protected
  table of the neighboring connection, or publish a query that reads it, or bring in one already
  published from another connection, or delete a files dataset, or preview or load the file that feeds
  the table. Without each change, a test fails.
- **The screen** (`e2e/archivos.spec.ts`): upload, review, fix a type, load, query from the editor, load
  again, remove; upload and load progress and cancellation; and a 375 px phone without horizontal
  scrolling in any state.

## For the team

1. **Excel.** A reader of our own for `.xlsx` (no dependency) or a library? Meanwhile the reference
   reads CSV, TSV and TXT.
2. **Data access across files connections** (extends ADR 0032). **Approved by the team on 18-Nov-2026.**
   The proposal above treats them as a single set, also for the preview and, since the review, for
   loading. The way out if it does not work is a schema and a role per connection within the same store,
   which changes task 16's contract. In plain words, with what each path costs and the review's
   recommendation: "Changes from the review", at the end.
3. **The default caps** `UPLOAD_MAX_MB` (200) and `MATERIALIZATION_MAX_ROWS` (5,000,000).
4. **A change to the conformance suite** (task 2, N4): the wrong credential and the server down can be
   omitted, under two conditions. It does not touch the connector contract.
5. **The "single door" rule** (`connection-boundary.test.ts`) now allows `server/files.ts` to call
   `session.read` (read the uploaded file) and `openConnectionSession`. The test also checks that the
   two places that open a file, preview and load, first require seeing the whole store.
6. **`apps/web/.env.example`** does not include the two new caps: this session has no permission to edit
   it. They are in `deploy/` and in `docs/installation.md`.

## Changes from the review (2026-11-18)

Another session reviewed the task from scratch, trying to break it: reading protected rows by some path
through the store, uploading files built to bring down the process, and removing each defense to see
whether some test noticed. Each fix has its test, written beforehand and seen to fail.

### What held up

- With free SQL, publishing, moving or deleting a dataset, a person with limited scope cannot reach a
  protected table of another files connection or of their own. Tested with a person who manages
  connections and sees only the north: every attempt is rejected, and removing the extension makes four
  tests fail. Moving had no test on files: the review added one (publishing on a SQL connection a query
  that reads the protected table and later moving it to a files one).
- Tricks inside the query (schemas, quotes, capitals, catalog views, `search_path`, guessed names) were
  not tested one by one, and there is no need: the code was read, and every path that decides per
  connection calls `connectionAccess` (the engine, publishing, moving, deleting, preview and load).
  Someone who does not see everything is rejected before their text reaches the store, and someone who
  does has it run as is, as on any connection.
- A part cannot be used in another upload, another connection or another space. File names do not reach
  any path, and table and column names do not reach any statement unquoted.
- The condition: the million-row test uploads in parts, previews, loads with the isolated role and
  queries through the engine; expected results are computed outside the database, and without a test
  database it fails instead of being skipped.
- The change to the suite: the other three connectors still pass `wrong_credential` and `unreachable` by
  command (they are not skipped), and removing either of the two conditions makes a test fail.
- The cache (task 10) is not in main: it does not apply yet. When it arrives, ADR 0032's rule (the
  decision goes into the key, and free SQL asks before searching) holds the same for the store. Task 10
  has already integrated it: the key for files connections adds what is loaded in the space (ADR 0041,
  "Integration with tasks 11 and 17").

### Serious ones, fixed

- **Loading did not require seeing the whole store.** Whoever manages connections but sees only the north
  took the saved file of the protected table (its number comes out in the list of tables) and
  loaded it over another table of the same connection that an open dataset allows reading: they read the
  three rows, the south ones too. They could also probe values without loading anything: with the region
  as integer and "norte" as empty text, the error names the first row that is not from the north. Now
  loading requires the same as the preview, before opening the file, and the single-door test checks
  both places.
- **A row had no width cap.** A 30 MB line of nothing but delimiters took the process to 2.4 GB of
  memory, kept it ten seconds without serving anyone and ended with an unclassified error. A file under
  1 MB (a header of 200,000 columns and 2,000 rows) kept it busy for 25 minutes in the preview. Now a
  row has at most 1,000 values: anything more is a `configuration` error that says to check the
  delimiter, raised as soon as the cap is exceeded.

### Minor ones, fixed

- **With very long rows, a batch was the whole file**: with 200 MB of 40 KB rows, 276 MB of memory at
  once. Batches are now also cut at 8 MB.
- **A number that does not fit as a decimal was inferred as decimal**, and the preview failed without
  letting another type be chosen. It stays text.
- **The error detail repeated the value the database did not accept** (an integer of more than 64 bits
  with the `integer` type chosen by hand): `value "999…" is out of range`. That detail is saved in the
  table's record. Fixed in the store (task 16's code): now it gives the class of the failure by its
  code, without the database's message.
- **The proposed table name could be unusable** (a long-named file starting with a number gave 65
  characters), and **a reserved word was accepted as a table name**: `order` could not be queried
  without quotes, and `select * from user` returned the name of the database role, not the table. Now
  the proposal carries `t_` and the word is rejected with its own message. A test compares the list with
  the words reserved by the store's database.
- **The preview sent values whole**: twenty rows of one-megabyte values were tens of megabytes. They are
  cut at 500 characters.
- **The screen**: someone who manages the connection but does not see all the rows read "you do not have
  permission to manage this connection"; now they read why they cannot preview or load. The table name
  field was not marked invalid for screen readers. The file field, which is not visible, received
  keyboard focus before the button.
- **Six defenses had no test guarding them** (they were removed one at a time, 39 in all, and nothing
  failed): that an upload belongs to its space, the part number, the permission when putting a part,
  closing or removing, that the cleanup does not take a file in use, that a connection with a table
  loading is not half deleted, and the byte cap when reading a part. Now each has its own. When a
  connection is deleted the tables are removed in name order, so the result is always the same.

### Noted, without change

- The race of a part with the closing or discarding of its upload, the cap on uploads and the error
  detail in the preview: in "What it costs".
- If the person changes an option (for example, removes the header) and loads without updating the
  preview, the confirmed types go with the old names: those that do not match are ignored and inferred.
  Nothing is lost, but it is not "exactly what was seen".
- Which connections share the store is decided in two places: `data-access.ts` (every family that is not
  `sql`, with the installation's registry) and `query-run.ts` (the `tabular` family). In an installation
  it is the same registry, and the difference only restricts more (a connection of the `api` family goes
  into the set even though it is not queried). (There is no set any more: ADR 0064.)
- The suite counts only `secret` fields as credentials. A connector that identifies itself some other
  way (tasks 22 and 23, with a provider's permissions) still has to supply its wrong credential: its
  review should check this.
- When a space is deleted, the parts of its files stay in the file store (F6).

### The extension of ADR 0032, for the team

Approved by the team on 18-Nov-2026, as the review recommended. Later, in another open item, the team
chose the alternative below (a schema and a role per connection): it is done in ADR 0064.

In plain words. All of a space's file tables live in the same place, and a query on any files connection
sees them all. The PR solves access by treating all the space's files connections as a single one: it is
enough for one files dataset to have a policy for nobody without "see all" to be able to write free SQL,
publish, preview or load a file on any files connection of that space. With the load fix, the review
found no path that reads more.

What it costs: splitting files into several connections does not split who sees them (you cannot have
protected "staff files" and "marketing files" open to free SQL from someone with limited scope), and the
sources of tasks 22 and 23 go into the same set. And the guarantee is the app's, not the database's:
every new path that opens the store has to remember to ask.

The alternative is a schema and a database role per connection within the same store: each files
connection would behave like a SQL one, the database itself would prevent crossing over and ADR 0032
would not be touched. It costs changing task 16's contract (opening the session per connection rather
than per space), a role and a pool of database connections for each files connection, and a query could
no longer join tables from two files connections.

The review's recommendation: approve the extension for F1. It is correct, it is small and it does not
touch the store. If two groups of files in the same space are meant to have different audiences, that
should be decided before there are installations with data (moving tables from one schema to another
later is a conversion), as a separate task on the store.

### Checked

Without turbo cache: `pnpm lint`, `pnpm typecheck`, `pnpm test` (682 tests in web, 47 in the connector,
178 in platform), `pnpm build`, `pnpm check:agnostic` and `node scripts/check-migrations.mjs`. The
conformance suite by command for the four connectors (files: 9 pass, 13 are skipped, 0 fail; the other
three pass `wrong_credential` and `unreachable`). The 30 walkthroughs, including the five in
`e2e/archivos.spec.ts`.
