# 0095. Online spreadsheet connector: a sheet and its range as a table

Phase and task: F1

Date: 2026-11-21. Status: accepted, reviewed. Task 23 of F1 (N3). It touches sensitive routes
(`packages/connector-*/src/`: it opens connections and stores a credential) and went through its own
review: two serious findings, fixed (the weight of a batch and the dependency on two other connectors,
which is now a shared package): see "Changes from the review". Anything marked as a proposal was not
requested.

What was asked: a sheet of an online spreadsheet is queried with SQL and a change in the spreadsheet is seen
on refreshing. The person chooses the spreadsheet, the sheet and the range, says whether the first row brings the
headers, and the types are inferred as in a text table (task 17). A real provider,
with what is each one's own in a small adapter. Read only and without the credential
coming out. The load, the query and the refresh are those of task 28 (ADR 0091), without a path of its own.

## Decision

### 1. The provider: Google Sheets, with a service account

The plan names two providers (Google's sheets and online Excel). The first was built because
it is the one that best meets "minimum read permission on what the person chose" without an
interactive authorization screen:

- The credential is a service account. **It only sees the spreadsheets someone shares with it**
  (as a reader): choosing what the product sees is sharing that spreadsheet, and the connector cannot
  see any other. There is no person behind it with all their files.
- The permission asked for is the read-only one for spreadsheets
  (`.../auth/spreadsheets.readonly`), the smallest that allows reading values. With it the provider
  rejects every write even if the account is an editor of the spreadsheet.
- There is no person's token to renew: the request signed with the key is exchanged for a token of
  one hour, and another is asked for when it expires. It is what the warehouse connector does, and the two use
  the same key reading and the same signature, from the shared package
  (`@mixto/source-kit/service-account`; see "Changes from the review", point 2).

The alternative, online Excel (Microsoft Graph), according to its public documentation asks to register an
application and have an administrator of the organization grant it an application permission (for
all files, or for chosen sites, which is granted separately for each site): broader or more
steps than sharing a spreadsheet. It was not tested here. It stays as the second adapter when someone
asks for it (see "For the tasks that follow").

### 2. One adapter per provider

`packages/connector-online-spreadsheet` is generic (id `online-spreadsheet`). What is a
provider's own fits in `SheetsProvider` (`provider.ts`):

| Method          | What is the provider's                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------ |
| `fields`        | The connection's fields: the key, and the addresses of the API and of the token.                 |
| `spreadsheetOf` | From what the person writes (an address or an identifier) to the spreadsheet.                    |
| `targetOf`      | Checking the sheet and the range, without the network, and building what to read.                |
| `open`          | Reading the connection's data and building the session: `authenticate`, `checkRead`, `readGrid`. |

An adapter delivers the cells already as text or empty (`Cell`). All the rest (the manifest, the
connection test, the session, inference, types, batching) knows nothing about any provider. The
`provider` field of the connection chooses the adapter; today it has a single option. The provider's
name and public address appear only inside the connector's folder, and its `package.json` declares the
platform (`"platforms": ["googleapis"]`), as the agnosticism rule requires.

**Writing another adapter** means: its file in `providers/`, registering it in `providers/index.ts`, and
adding its option to the `provider` field and its fields (with `visibleWhen` on its id) to the manifest.
Nothing in the core or the app changes.

### 3. No catalog: the spreadsheet and sheet are typed in, and the existing resources screen works

ADR 0091 predicted that task 23 would pick a resource from a catalog, requiring a version 2 of the
`resource-load` document and a new screen. **It was not done that way** (proposal):

- Listing an account's spreadsheets needs a broader permission (reading storage files) than reading the
  one the person chose, and the service account sees only what is shared with it, so the list would also
  be short and confusing.
- With the resource's options (`spreadsheet`, `sheet`, `range`, `header`) and without declaring
  `catalog`, `readsByOptions` returns true and task 28's screen, routes, refresh and `replaces` work as
  they are. That is what the task requires: no per-connector interface code, and adding the connector
  changes only its folder and the lockfile. The `resource-load` document does not change (it stays at
  its version 1).

Cost: the sheet is typed rather than chosen from a list. A typo shows up in the preview (a sheet that
does not exist is `configuration`) before loading anything.

### 4. How it is read, and why

`spreadsheets.values.get` is requested with computed, unformatted values
(`valueRenderOption=UNFORMATTED_VALUE`) and dates as text in the cell's format
(`dateTimeRenderOption=FORMATTED_STRING`):

- A number arrives as a number, without the currency symbol or the locale-dependent thousands
  separators; a yes/no arrives as a boolean.
- A date arrives as the cell shows it. If the spreadsheet formats it `AAAA-MM-DD`, task 17's inference
  recognizes it as `date`; with another format (`04/03/2031`) it stays as text, the same as in a CSV.
  Asking for dates as serial numbers and guessing which columns are dates would require each cell's
  format (another request, or a much heavier response). **Changed by ADR 0128:** the date is no longer
  read as the cell shows it but as a serial number, and the cell's format says whether it is a date; it
  arrives as `date`, `datetime` or `time` in any language. The rest of this point still applies.
- An empty cell is null in every type, including text: a spreadsheet does not distinguish an empty cell
  from an empty string, and giving `""` to some and null to others (trailing ones do not arrive) would
  depend on their position in the row. That is why the `binary` type is left out of the suite
  (`unsupportedTypes`): the "empty but not null" row it asks for does not exist in a spreadsheet. A
  binary is read, as base64 in text with the type corrected (tested).
- The provider omits trailing empty cells in each row and trailing empty rows: the table is as wide as
  the widest row, missing values are null, and an empty row in the middle stays as a row of nulls
  (nothing is silently dropped).

**Caps.** The table is as wide as the widest row, with task 17's cap (1,000 columns, `MAX_ROW_CELLS`):
exceeding it is a source `configuration` error, not a store error. The width is computed with a loop:
with `Math.max(...)` a sheet of half a million rows overflowed the stack (tested at that size). A batch
is cut by row count and also by the size of its converted values (`MAX_BATCH_CHARS`, 8 MiB, the file
reader's cap): the review added it, point 1. A text table's caps are defined only once, in
`@mixto/source-kit/limits`.

**A single read per load.** (ADR 0128 qualifies this: a sheet with numbers also requests the cells of
its number columns, with value and format, and compares each value with the one read; if they do not fit
in one response it requests them in chunks. What is delivered is still a single read of values, or an
error.) The whole range arrives in one response, and inference examines those same rows and delivers
them: there is no second trip to the source. A spreadsheet that changes while being read cannot yield a
table whose types do not match its rows (task 17 reads the file twice because it processes it in
chunks). The price: the whole sheet has to fit in memory, with a cap of 16 MiB per response and the
read's byte budget (`maxBytesRead`); exceeding it is `limit_exceeded`, never a truncated sheet. That is
why it does not declare `streaming`. A larger sheet is loaded by ranges (the form allows it, and they
are loaded as separate tables).

Inference, column names (empty and repeated ones get their own) and the conversion of each value are
those of task 17: they are used from the shared package (`@mixto/source-kit/cells`) instead of writing
another. Types the person corrects work the same way, and a value that does not fit its type is
`configuration` with the row and the column, never the value.

### 5. Read only, and what the connection test says

- It requests a single permission, read, and never sends anything but `GET` (the exchange of the
  signature for the token is the only `POST`). The test checks it against the simulated provider, which
  counts the writes it receives and the permissions asked of it (once per token).
- The connection test does **not** stop at that permission: it asks for a second one, also read-only, to
  warn whether the account can edit. That is point 8 below (before it, `write_check` was `skipped` and
  the test said `unknown`; the product could not write anyway because the load's token does not allow
  it).

### 6. Secrets

- The key goes in a multi-line `secret` field (the account's JSON file, like the warehouse one). The API
  and token addresses are separate, readable fields: changing them forces the credential to be
  re-entered (ADR 0024), so a saved key is never sent to a destination someone else chose.
- The vault does not know what derives from the key (the signed request and the token). **No error
  message echoes a provider response or anything sent to it**: the messages are fixed, the source
  message carries only the status and what was requested, in fixed wording, and `fetch` errors are
  discarded without their cause. It was tested by having the provider echo the key, the file and a token
  in its errors, through the connection test, opening, reading, preview and refresh, and searching for
  them in every output (errors, log, account row, audit, history and the page).
- The token travels in a header, never in a URL. Redirects are not followed (the credential does not
  leave the chosen provider). `http` only if the connection allows it.
- Changing the API address, the token one or `allowPlainHttp` of a saved connection, without sending the
  key again, is rejected (`secrets_required`): this is the app's rule for every readable field
  (`mergeConfig`), tested with this connector. Cost: `testSpreadsheet` (also readable) forces the key to
  be re-entered too.
- Destinations go through the network gate (task 4): the `resolve` step asks for each server
  (API and token) before calling.

### 7. A refresh that fails leaves the previous load whole

The guarantee is the store's (ADR 0091, point 6). Two failure modes, both tested against the real
database and store (`resource-load-spreadsheet.test.ts`):

- **Before delivering rows** (the provider cuts the response, answers 5xx or 401/403/404, the sheet no
  longer exists, the spreadsheet is no longer shared): the connector throws when opening the read,
  before the store takes the name. The table, its account and its origin are not touched, the row stays
  `ready`, and the error reaches whoever asked for the refresh. Like the API with its first page.
- **Halfway through delivery** (a value of a later row does not fit the type the person confirmed): the
  store already loaded into a separate table, swaps it only if it finishes, and the row is left `failed`
  with the error. The previous table stays whole. The test uses a 12,000-row sheet with the bad value in
  the third batch of 5,000 and checks the progress: at least one whole batch of rows reached the store
  before the failure (with a small sheet the error was thrown while building the first batch, before the
  store received anything).

**What this assumes, and what happens if it fails:**

- That a truncated response is not mistaken for a complete one: a truncated body is never delivered (it
  fails as `unavailable`), and truncated JSON is not parsed either. If the provider delivered a
  well-formed but incomplete response (a range trimmed without warning), the connector cannot know: the
  table would be what was read. Nothing previously there is lost or corrupted; the new table is what the
  provider said.
- That the spreadsheet does not change while being read: with a single response, what is read is a
  consistent snapshot of the range (which the provider guarantees per request).
- That `valueRenderOption`/`dateTimeRenderOption` behave as the provider's public documentation says.
  **It was not checked against a real spreadsheet** (the team provides it, see the PR): the simulated
  provider was written from that documentation. If the combination produced a different date or number
  format, the final check will show it, and the change fits within the adapter.

## For the tasks that follow

- **Another provider (online Excel).** Write its adapter; see point 2. Mind what the connector assumes
  today: that the provider delivers the whole range in one response (`readGrid` returns `Grid`). A
  provider that only paginates needs to join the pages inside its adapter (with the same byte cap) or
  have `readGrid` deliver in chunks and the reader stop holding all rows in memory. That would change
  `reader.ts`, not the contract.
- **Choosing the sheet from a list.** Today it is typed. A list would require a resource field whose
  options come from the source (a new field type in the connector contract, which the team approves) or
  a catalog with its screen (ADR 0091). It goes to an issue if requested.
- **Dates in another format.** Solved in ADR 0128: they are recognized by the cell's format.
- **Common HTTP client.** `http.ts` repeats the essentials of `connector-api/src/service.ts` (body cap,
  waiting on a 429, classes by status). It is worth extracting to one place when there is a third HTTP
  connector, with the review that touching `packages/connectors/src/` requires.
- **What two connectors share goes in `packages/source-kit`**, never in a connector: no connector
  depends on another (`scripts/independent-connectors.test.mjs` checks it). Today it has inference and
  cell conversion (`./cells`), a text table's caps (`./limits`) and a service account's key
  (`./service-account`). Task 22 (remote file) will also need the separate text reader that today lives
  in `connector-files` (`csv.ts`, `reader.ts`): it is moved there, an `exports` is not opened on the
  connector. See "Changes from the review", point 2.

## How it is tested (task 23; point 8 is covered in its own section)

- `packages/connector-online-spreadsheet`: the conformance suite (16 pass, 10 are skipped with their
  reason: they only apply to SQL or to capabilities it does not declare) and 52 tests of its own:
  headers, types, uneven rows, dates, the range and names with quotes, corrected types, a change in the
  spreadsheet, read-only behavior (permission requested, zero writes, token in a header), each provider
  status with its class, the quota, a 429 that is waited out and one that is not, the token rejected
  halfway, the cut response, malformed responses, the redirect, the byte cap, cancellation, the closed
  session, the credential and the secrets.
- `apps/web/src/server/resource-load-spreadsheet.test.ts` (22 tests, real database and store): loading,
  querying with SQL from a dataset, refreshing and seeing the change, the cache, the two failure modes,
  permissions, the preview and secrets in every output.
- Walkthrough `e2e/planilla.spec.ts`: the connection, the sheet, the preview with its types, the load,
  the dataset in the editor, a change in the spreadsheet and the refresh, a provider failure and the
  table that stays, the key that does not come back and that nothing was written.
- `imagen/caso.mjs`: inside the real image, it tests and saves the connection, loads the sheet and
  queries it (simulated source without imports in `imagen/fuente-simulada.mjs`, which checks the
  request's issuer and recipient and that it asks for read-only, but not the signature).

## Changes from the review

A review of its own (2026-11-21), in another session and from scratch, with Fable 5.2 and high effort.
Two serious findings, both of the phase, fixed in the review PR, each with a test that fails without the
fix. The minor findings go to an issue.

1. **A batch had no weight cap (criterion "Limits").** `reader.ts` cut the batch only by rows
   (`maxBatchRows`, 5,000 in a load). A text cell `1e999` is five characters in the sheet and, as a
   decimal, a thousand digits; inference gives it that type by itself. Measured against the simulated
   source: a 2,050-row by 1,000-column sheet weighs 16.4 MB (it fits within the 16 MiB response cap) and
   came out as **a single batch of 2,050 million characters, using 2 GB of memory**. It fits in a real
   spreadsheet (two million cells), and anyone who can edit the sheet can build it, without
   administering the connection, if the provider delivers that cell as text (not tested against the real
   one). Even if it did not: a genuinely large number (up to 1.8e308) arrives as a number, is written
   `1e+308` and takes 309 digits as a decimal, some 40 times what was read. It is another change's case,
   which the file reader had already solved, and this path did not go through that reader. _Fix:_ the
   batch is also closed on reaching `MAX_BATCH_CHARS` (8 MiB) of converted values; `convert()` already
   said how much each row weighs and it was being discarded. _Test:_ "un lote se corta también por lo
   que pesan sus valores ya convertidos" (`connector.test.ts`); without the fix it gives a batch of 40
   million characters where the cap is 8 MiB plus one row.

2. **The connector depended on two other connectors (criterion "Really universal").** The PR imported
   `@mixto/connector-files/cells` and `@mixto/connector-bigquery/credentials`, adding an `exports` line
   to each one's `package.json` for that. That breaks the criterion (outside the folder only
   `pnpm-lock.yaml` changes, connectors guide, section 4) and leaves three things broken: (a) removing a
   connector is no longer just deleting its folder (ADR 0081): in a copy, without
   `packages/connector-bigquery` or without `packages/connector-files`, `pnpm install` fails with
   `ERR_PNPM_WORKSPACE_PKG_NOT_FOUND`; (b) the next connector that reuses something (task 22) would have
   to touch other connectors again; (c) a connector's `package.json` is not a sensitive route, and those
   lines decide which of a connector's code another one loads. _Fix:_ a shared package,
   `packages/source-kit` (`@mixto/source-kit`), which declares only `@mixto/connectors` and depends on
   no connector or on the app. There `cells.ts` and its test (from `connector-files`) and
   `credentials.ts` (from `connector-bigquery`, now `service-account.ts`) were **moved**, with their
   history and without changing their logic. The caps that `cells.ts` read from `csv.ts` (`Cell`,
   `MAX_CELL_CHARS`, `MAX_ROW_CELLS`, `MAX_ROW_CHARS`) and `MAX_BATCH_CHARS` (from `reader.ts`) went to
   `limits.ts` with the same values; `connector-files` re-exports them from where they were, so none of
   its tests changed. The three connectors declare the package, and the two `exports` were removed.
   `packages/source-kit/src/` entered the sensitive routes: the connectors load it like their `src/`,
   and it reads a key. _Test:_ `scripts/independent-connectors.test.mjs` (runs in `pnpm test`): no
   connector declares an `@mixto/connector-*`, and in a copy of the repo it deletes each connector's
   folder, one at a time, and `pnpm install` has to pass with the rest. Without the fix both fail.

   **Why a separate package and not subpaths of `@mixto/connectors`** (it would have avoided a new
   package, and it is already on the sensitive routes): the contract package carries only the contract.
   Cell inference and, above all, a service account's key (the credential of a family of providers) are
   connector components, not what the team approved as contract. The orchestrator decided it on
   21-Nov-2026.

   **What is left out of this fix.** Rule 5 of `scripts/check-deps.mjs` (connector code does not reach
   the network on its own) applies to `@mixto/connectors` and `@mixto/connector-*`, not yet to
   `@mixto/source-kit`; today the package opens no connection. Another change modifies that file and the
   rule is added in its review. The connectors guide (`docs/connectors/guide.md`, also of another
   change) does not yet name the shared package. The image test: on the task's branch,
   `scripts/image-affected.mjs` still runs only when `packages/connector-*` changes, and the moved code
   is no longer there. In main the rule has been inverted by another change (it runs unless everything
   that changed is exempt), so a change in `packages/source-kit/src/` does run the image test (checked
   with main's script). The gap closes when the branch is merged with main, which is what the local
   control tests. The image test was run with the new package: 7 pass, and the shared code ends up
   inside the built server even though the app does not declare the package.

**What was checked and is fine.** Network, caps and waits, with its own reproductions against the
simulated source and a raw server; secrets, permissions and the contract, by reading the code and
running the builder's tests and the suite, without new probes:

- **Network.** A metadata-service destination in the API or token address is rejected at the `resolve`
  step; a redirect from the provider to an internal destination is not followed (`configuration`). The
  spreadsheet, sheet and range cannot construct another address: the spreadsheet has to be an identifier
  or an address of the provider, the range matches a fixed form, and the sheet name always travels
  quoted and encoded (`..`, `/`, `?`, `#`, `%2e` arrive as text of the range).
- **Caps and waits.** A response that drips forever is cut off by the caller's deadline (class
  `timeout`) or when the session closes, leaving no live request. A declared size smaller or larger than
  what arrives never produces a table (`unavailable`). With no declared size and over the cap, it stops
  with `limit_exceeded` without reading it all (the server managed to send 20 MiB of 400). The network
  gate does not ask for compression, so the cap counts the bytes that travel.
- **Secrets, permissions, contract.** The messages are fixed; there is no new route, screen or document;
  `packages/connectors/src/` did not change. The suite gives 16 pass and 10 skipped, each with
  a true reason.
- **What remains as minor: the event loop.** Inference processes the whole sheet in one go, without
  yielding the thread. With the worst response that fits in 16 MiB (a row of 1,000 columns and 5.6
  million empty rows) opening the read blocked the process 5.9 seconds (measured); during that stretch
  neither the deadline nor cancellation can interrupt, though they do once it ends. A real spreadsheet
  does not get there (its cell cap gives, at most, tens of milliseconds): it takes a provider that lies,
  and the provider's address is fixed by whoever administers the connection and knows the key. That is
  why it is minor and not "it hangs": it is bounded by the byte cap and someone who only edits a sheet
  cannot reach it. The fix is to yield the thread every so many rows while inferring.
- **Agnosticism.** The provider's name is only in the connector's folder. The app test and the
  walkthrough live outside the folder, like task 28's: they are new files, change no existing ones, and
  use the generic screen and routes.

**`write_check` was still `unknown` when the task went in, and the team decided to actually warn
(22-Nov-2026): see point 8 below.** What the review said: according to the provider's public
documentation, with the permission to read spreadsheets there is no complete way of knowing whether the
account can edit: that information is in the files API (`capabilities.canEdit`), which does not accept
that permission, and the spreadsheets API only reports it for protected ranges. `unknown` is what point
7 of ADR 0066 requires ("could not be found out"), and the screen says so ("Could not check whether the
credential can write"). The F1 criterion requires a warning when the credential can write: here the
token the product uses can never write, but the key could obtain a broader one if the account is an
editor. Finding that out requires a second permission (reading file metadata) used only by the
connection test. It is left to the team.

**What is not proven until the check against the team's spreadsheet.** The simulated source was compared
with the provider's public documentation (the route and parameters of the read, the two value and date
options, A1 notation, the exchange of the signed request, the accepted permissions) and matches in what
the connector uses. It cannot be verified without the real provider:

- That a sheet name with a single quote is written by doubling the quote. The documentation only shows
  the name in quotes, without saying how an embedded quote is escaped; the simulator accepts what the
  connector sends.
- That the whole sheet, asked for only with its quoted name, is the sheet and not a range with the same
  name. The documentation says that, quoted, it is the sheet; it was not tested.
- The exact form of dates with `FORMATTED_STRING` (it depends on the spreadsheet's language) and the
  error statuses (the error documentation mentions 400, 500 and 503; the quota page, 429; the
  simulator's 403 and 404 come from the general form of the API). A cell with a formula error arrives as
  text (`#DIV/0!`) and leaves the column as text; it is not simulated.
- That a large sheet responds within the provider's deadline (it times out at 180 seconds and recommends
  2 MB responses): the connector reads up to 16 MiB in one request.

## Point 8: the connection test warns if the account can edit

Status of this section: accepted, reviewed (two serious findings, fixed: see "Changes from the review of
point 8", at the end). Team decision of 22-Nov-2026 on the F1 criterion "Read only": the connection test
has to **warn** when the credential can write. According to the review of the point above, the
permission to read spreadsheets gives no complete way of knowing this: the information is in the
provider's files API, which does not accept that permission.

### What is done

- **A second permission, only for the connection test.** `drive.metadata.readonly` (`FILES_SCOPE`):
  seeing the metadata of files shared with the account, not their content. It is read-only and the
  narrowest that returns `capabilities.canEdit`. It goes with **its own token**: the signed request is
  exchanged twice, once for each permission, and the tokens are not mixed. The one used by the load, the
  preview and the refresh still asks only for `spreadsheets.readonly`, and the connection test is the
  only path that reaches the token of the second permission. The simulated provider rejects with 403 the
  token that does not correspond to each API (the spreadsheets one with the files token and vice versa),
  so the separation is not merely the connector's promise.
- **What it checks.** `not_detected` means the complete check of ADR 0066, point 7, not merely "the test
  spreadsheet cannot be edited". First the test spreadsheet, if there is one (`files.get` with
  `fields=capabilities/canEdit`: it is what the person chose, and it is checked even if the account sees
  more files than the cap), and then **all the spreadsheets the account sees** (`files.list`,
  spreadsheets only, paginated, including those on shared drives and in the trash, which remain shared
  with the account; the review added the latter):
  - any one is editable: `detected`, and nothing more is requested;
  - all were seen and none is editable: `not_detected`;
  - anything else: `unknown` with its reason (below). It also works without a test spreadsheet. An
    account that sees **no** spreadsheet gets `unknown` (without a reason), not `not_detected`: nothing
    was checked (like a warehouse with no tables). So an account that only reads the test spreadsheet
    but edits another comes out as `detected`: the account can write, and the product cannot guarantee
    it will never use the other.
- **Nothing seen is exposed.** The request asks only for `capabilities/canEdit` (plus `nextPageToken`
  and `incompleteSearch` in the listing): no spreadsheet's name, identifier or address is requested,
  much less saved. In the result, the log, the history and the audit only `detected`, `not_detected` or
  `unknown` with its error class come out. A test searches all of these for the spreadsheets'
  identifiers and names.
- **The cap and the deadline belong to the connection; they are not hard-coded.** Two readable, advanced
  fields: `writeCheckMaxFiles` (how many spreadsheets it checks; by default 500, from 1 to 5,000) and
  `writeCheckMaxSeconds` (how long the check may take; default 10, from 1 to 20: the maximum was 60 and
  the review lowered it so that it fits within the app's test deadline). The default values are manifest
  constants (`WRITE_CHECK_MAX_FILES`, `WRITE_CHECK_MAX_SECONDS`) and the contract rejects a value
  outside its range before it reaches the connector. More spreadsheets than the cap, with none editable,
  is `unknown` (`limit_exceeded`), never `not_detected`. The check has its own deadline, separate from
  the whole test's: if it expires, `unknown` (`timeout`) and the test continues. Canceling the test, by
  contrast, comes out as canceled, as in any other step. They were made fields (and not a factory
  option, like the warehouse's deadline) because the app creates the factory without options, so an
  installation with many spreadsheets can tune them without touching code. Cost: as with every readable
  field, changing them in a saved connection forces the key to be re-entered (ADR 0024).

### When it cannot be determined

`unknown`, `ok: true` and the `write_check` step `skipped` **with its reason** (the error class and its
original message in `error`). It happens if the second permission is not granted (`permission`; the
token exchange rejected), if the files API is not enabled in the account's project (403, `permission`:
it is the realistic case of a service account), if it does not respond or responds badly (`unavailable`,
`timeout`), if it asks to wait indefinitely, if the address is not allowed (`configuration`), if the
account sees no spreadsheet (without a reason), if the edit flag is neither true nor false, if the
provider does not say the search was complete (it reports it as incomplete, says nothing or says
something else) or if there are more spreadsheets than the cap. `not_detected` is never reported without
having looked, and none of these failures breaks the test or the connection: it can still be opened and
read.

The reason goes in the `error` of a step that did not fail (`skipped`). The shape of `TestStepResult`
allows it and the screen already shows it, but the contract's comment says "why it failed, when it
failed". **This is a proposal** and is left for the next round of the contract, which the team approves
(see "For the tasks that follow").

### The new address: `driveUrl`

The files API is another server than the spreadsheets one, so the connection adds a readable, advanced
field, `driveUrl` (empty: the public address). Like every readable field, changing it in a saved
connection forces writing the key again (ADR 0024, `mergeConfig`). Since the credential travels to this
address:

- It goes through the network gate (task 4) **before requesting the token**: an address the installation
  does not allow (a private network, the metadata service) receives nothing, not even the token. Only
  `https`, or `http` if the connection allows unencrypted addresses; without user, without parameters; a
  redirect is not followed. All exactly as for the API and token addresses, using the same function.
- It does not go in `session.targets`: those destinations are resolved at the `resolve` step, and an
  unreachable files server must not break the test or the load. It is only checked when used.
- A mistyped address only spoils the check (`unknown`), not reading.
- **Stored version: bumped to 2.** The connection's fields changed, so the rule requires a new version
  and a conversion. The conversion from 1 to 2 changes nothing (`{ 1: {} }`): `driveUrl` is optional and
  without a value uses the public address. The harness includes a saved version-1 example and the test
  reads data saved with 1 and with 2. The stored version is also recorded in the origin of tables loaded
  from now on (`settingsVersion: 2`); existing ones are converted when read, as always.

### The warning's text

Without touching the contract, the warning is the app's generic text `connections.test.write.detected`
(es and en), which **changed** so that it is true for all the connectors that today say `detected`:
"This credential can write to the source. Mixto Lab only reads, but the credential is the only
guarantee: use a read-only one (create another or, if the source is shared with the account, share it
only as a reader)." It was checked against each of them: Postgres (the role can write: create another
read-only one), the warehouse (the account can write to a table: create another), the queryable API (the
service announces methods that write: another read-only credential) and the online spreadsheet (the
account is an editor: share it only as a reader). The help text of the test-spreadsheet field, which
belongs to the connector (es and en), says that the test asks for the second permission and why. A
spreadsheet-specific text ("this account can edit the spreadsheet: share it as a reader") would need a
per-connector text slot in the contract; it is left for the next round.

### What this assumes, and what happens if it fails

- That, with `drive.metadata.readonly`, the files API delivers `capabilities.canEdit` and lets list with
  `corpora=allDrives`. According to its public documentation it does; **this was not checked against a
  real spreadsheet** (the simulator was written from that documentation). If it did not, the response
  would lack the flag, and that is `unknown`, never `not_detected`.
- That the API listing is up to date: a spreadsheet shared with edit access seconds ago might not appear
  yet. This is ADR 0066's usual caveat: `not_detected` is a complete check, not a guarantee.
- That the provider does not limit the list silently. Only `incompleteSearch: false` counts as a
  complete list; with it missing, or with any other value, the result is `unknown`. If the real API
  omitted the field when the search was complete, the test would always report `unknown` for a reader
  account (never a spurious `not_detected`): the check will show it.
- That the list includes everything the account can edit. This is not verified for a spreadsheet the
  account reaches only **through a link** ("anyone with the link can edit") or **through a group**:
  according to the documentation, one shared by link does not appear in the list until the account opens
  it. The test spreadsheet is queried individually, so that one is seen; another loaded later as a
  resource is not. If this assumption fails, the test reports `not_detected` for an account that could
  edit that spreadsheet; the product still does not write, because the load's token does not allow it.
  The review noted it and it goes to the check.
- That `capabilities.canEdit` tells the truth about a spreadsheet in the trash. The review added it (it
  used to be excluded); if the provider flagged it editable when it is not, the cost is one warning too
  many, never one too few.
- Nothing is lost or corrupted: the check only reads, and if it fails the connection stays as it was.

### What the team has to do in the check with the real spreadsheet

1. In the console of the service account's project, **enable the files API** (Google Drive API).
   Otherwise the test gives `unknown` with `permission`, which is the expected case.
2. With a spreadsheet shared **only as a reader** with the service account: create the connection with
   the key and that spreadsheet as "Spreadsheet to test with", and test. The result must be "No write
   permission was found for this credential" (`not_detected`).
3. Change that spreadsheet's permission to **editor** (or share another as editor) and test again: the
   result must be "This credential can write to the source…" with the advice to share it only as a
   reader (`detected`).
4. Remove the account from the list of spreadsheets, or leave the files API disabled: the result must be
   "Could not check whether the credential can write" with the reason, and the connection must still be
   able to load.
5. Make sure the service account's list does not hold many unrelated spreadsheets: the check looks at up
   to 500 and, if there are more with none editable, it says `unknown`.
6. While at it, record what `files.list` returned with `corpora=allDrives` and `supportsAllDrives=true`
   (only whether it brings `capabilities.canEdit` and `incompleteSearch`, without names), because it
   depends most on the real API.
7. (From the review.) Share a spreadsheet as editor **by link** and another **with a group** the account
   belongs to, without opening them, and test: note whether `detected` comes out. Also move a
   spreadsheet shared with edit access to the trash: the result must still be `detected`.

### For the tasks that follow

- **Contract (next round, the team approves it).** Two things this fix could not do without touching it:
  a place for the reason of an `unknown` (today it goes in the `error` of a `skipped` step, contrary to
  the comment on `TestStepResult.error`), and a per-connector warning text (today it is the app's
  generic one).
- **Another provider.** `checkWrite` is part of `ProviderSession`: a new adapter implements it
  with its own (it returns `detected` or `not_detected`, or throws a `SourceError`) and the connector stays
  the same. A provider that cannot know it throws `configuration` or `unavailable`.
- **The app's deadline.** The connection test has its own deadline (`CONNECTION_TEST_TIMEOUT_MS`, 30 s).
  The earlier steps plus the check's 10 s fit, but if a slow source uses up almost all the time, the
  app's deadline cuts the whole test (`timeout`) instead of leaving the check `unknown`: nothing is lost
  or corrupted; it is the same cut as for any other step. The field's maximum (20 s,
  `WRITE_CHECK_SECONDS_CEILING`) leaves a third of that deadline for the previous steps, and an app test
  compares it with `CONNECTION_TEST_TIMEOUT_MS`: anyone who changes one of the two numbers sees it go
  red. **For the next round of the contract:** have the test context carry its deadline, and the
  connector bound the check by the time left instead of a number of its own.
- **The harness.** It delivers an editor account (`writer`) and one that reads the suite's spreadsheet and
  edits another (`partialWriter`): the suite checks that the test never says `not_detected` of them.

### Changes from the review of point 8

A review of its own, on 2026-11-22, in another session and from scratch, with Fable 5.2 and high effort.
It found two serious issues, fixed here, each with a test that fails without its fix.

**Serious 1 (phase-level): the check's deadline did not cover the name lookup for the files server.**

- **What was happening.** Before requesting the token for the second permission, the adapter passes
  `driveUrl` through the network gate (`network.endpoint`). That call does not take the signal and was
  awaited as is: neither the check's deadline (`writeCheckMaxSeconds`) nor cancellation could cut it.
  With a name that does not resolve, only the gate's deadline (30 s) cut it, the same as the app's
  connection-test deadline: the whole test failed with "took too long" and the connection was marked as
  having failed its test, although connecting, identifying and reading had passed. The condition says
  that if the provider does not respond, the test says `unknown` and the connection remains usable. It
  is the same serious finding as the warehouse's in ADR 0066 ("the check had no time of its own"), by
  another path.
- **Reproduced.** In the connector, with the real gate and a resolver that never answers: the test does
  not return (not with `writeCheckMaxSeconds: 1`, nor on cancel). In the app, with a test deadline of 3
  s: `testConnection` throws `timeout` and leaves `lastTestOk` false.
- **The fix.** The wait on `network.endpoint` does not outlast the check's deadline or cancellation
  (`untilAborted`, the same wait the `resolve` step already used, now in `http.ts` for both). That also
  means the wait no longer leaves an unhandled rejection if the signal arrives already aborted. What it
  assumes: the name lookup stays alive until the gate's deadline with nobody awaiting it; it saves
  nothing and whatever it returns is discarded. Truly canceling it requires `ConnectorNetwork.endpoint`
  to take the signal, which means changing the contract.
- **The tests.** `connector.test.ts`, "el nombre del servidor de archivos no se resuelve nunca": it
  comes out `unknown` with `timeout` and the complete report, and whoever cancels receives their reason.
  The cancellation fires when the resolver receives the query, not on a timer.

**Serious 2 (phase-level): `not_detected` without looking at spreadsheets in the trash.**

- **What was happening.** The list was asked for with `trashed=false`. A spreadsheet in the trash stays
  shared with the account until permanently deleted, and the listing returns it unless excluded. An
  account that reads one spreadsheet and edits another that is in the trash came out `not_detected`: "no
  write permission was found" was reported without having looked at everything the source allows one to
  look at (ADR 0066, point 7, and what the orchestrator decided for this fix: `not_detected` is a
  complete check of what the account sees).
- **The fix.** The search no longer excludes the trash. The simulated provider was taught to behave like
  the public API: without `trashed` in the query it also returns trashed files, and with `trashed=false`
  it omits them.
- **The test.** `connector.test.ts`, "una planilla que la cuenta edita y está en la papelera
  también cuenta". Without the fix it gives `not_detected`.
- **What it assumes.** That an editor account can write to a spreadsheet in the trash (not checked
  against the real provider). If it cannot, the warning is superfluous, and superfluous is the safe
  side. It goes to the check.

**What was run and did not fail.** A redirect from the files API (301, 302, 303, 307 and 308 to another
server: it receives no request and comes out `unknown`); a body that stalls halfway without closing (the
check's deadline cuts it); changing only `driveUrl` in a saved connection without writing the key (it is
rejected); a connection saved with version 1 and without the new fields (it is tested, loads and
refreshes); and the adapter's mutations (no cap, no `incompleteSearch`, accepting a missing edit flag,
the wrong token, no network gate, only the first page, no deadline): each goes red.

**Minor findings, not fixed here** (they go to an issue; two were fixed afterwards, below): no test
covers the shared-drive parameters or a redirect from the files API; the cancel test uses a 150 ms timer
and the "does not respond" one measures time; the reason for a skipped step is displayed in red; and
this ADR said `configuration` where an account without spreadsheets gives no reason (corrected above).

**Two minor findings added after the review** (requested by the orchestrator the same day, before the
control run), each with a test that fails without the change:

- **The field's maximum deadline did not fit within the test's.** `writeCheckMaxSeconds` accepted up to
  60 s and the app's connection test is cut at 30 (`CONNECTION_TEST_TIMEOUT_MS`). With 30 or more and
  the files API not responding, the whole test failed on deadline and the connection was marked as
  failed, instead of saying `unknown` (reproduced at scale: a 3 s check against a 1.5 s test). The
  maximum is lowered to 20 s (`WRITE_CHECK_SECONDS_CEILING`). The app's deadline is not configured (it
  is a constant of `connections.ts`; `testTimeoutMs` is only for tests) and the connector cannot read it
  unless it goes into the contract, so the number is written in the manifest and an app test ties the
  two together (`resource-load-spreadsheet.test.ts`): the field's maximum does not exceed two thirds of
  the test's deadline. What it assumes: that resolving, connecting, identifying and reading fit in the
  remaining third; if not, the app's deadline cuts, losing nothing. No saved connections had more than
  20: the field is not yet in main.
- **`incompleteSearch` fails closed.** Previously only `true` counted as incomplete, and a response
  lacking the field was taken as complete. Now only `false` counts as complete: with the field missing,
  or with any other value, it is `unknown` (`unavailable`), never `not_detected`. This is the same rule
  that already applied to the edit flag. Tests in `connector.test.ts` (field missing, a string, and
  empty); the edit-flag and next-page tests now carry `incompleteSearch: false` so they keep testing
  their own thing. Unchanged: an incomplete list containing an editable spreadsheet still gives
  `unknown` rather than `detected`; checking the spreadsheets first and then whether the list is
  complete would warn in that case too, and it is recorded with the minor findings.
