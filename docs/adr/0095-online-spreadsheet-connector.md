# 0095. Online spreadsheet connector: a sheet and its range as a table

Date: 2026-11-21. Status: accepted, reviewed. Task 23 of F1 (N3). It touches sensitive
routes (`packages/connector-*/src/`: it opens connections and stores a credential) and went through its
own review: two serious findings, fixed (the weight of a batch and the dependency on two other
connectors, which is now a shared package): see "Changes from the review". What is marked as a
proposal was not asked for.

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
connection test, the session, inference, types, batching) knows of no provider. The
`provider` field of the connection chooses the adapter; today it has a single option. The
provider's name and its public address only appear inside the connector's folder, and its
`package.json` declares the platform (`"platforms": ["googleapis"]`), as the
agnosticism rule asks.

**Writing another adapter** is: its file in `providers/`, noting it in `providers/index.ts`, adding
its option to the `provider` field and its fields (with `visibleWhen` by its id) to the manifest. Nothing of the
core or the app changes.

### 3. Without a catalog: the spreadsheet and the sheet are written, and the resources screen already serves

ADR 0091 predicted that task 23 would choose a resource from a catalog, and that that would ask for a
version 2 of the `resource-load` document and a new screen. **It was not done that way** (proposal):

- Listing an account's spreadsheets asks for a broader permission (that of reading files of the
  storage) than reading the one the person chose, and the service account sees only what is shared,
  so the listing would also be short and confusing.
- With the resource's options (`spreadsheet`, `sheet`, `range`, `header`) and without declaring
  `catalog`, `readsByOptions` gives true and task 28's screen, routes, refresh and `replaces`
  serve as they are. That is what the task asks: no interface code per connector, and
  that adding the connector change only its folder and the lockfile. The `resource-load` document does not
  change (it stays at its version 1).

Cost: the sheet is written and not chosen from a list. A typo is seen in the preview
(a sheet that does not exist is `configuration`) before loading anything.

### 4. How it is read, and why that way

`spreadsheets.values.get` is asked for with the computed and unformatted values
(`valueRenderOption=UNFORMATTED_VALUE`) and dates as text in the cell's format
(`dateTimeRenderOption=FORMATTED_STRING`):

- A number arrives as a number, without the currency symbol or the thousands separators that depend
  on the spreadsheet's language; a yes or no arrives as a boolean.
- A date arrives as the cell shows it. If the spreadsheet formats it `AAAA-MM-DD`, task 17's inference
  recognizes it as `date`; with another format (`04/03/2031`) it stays as text, the same
  as in a CSV. Asking for the date as a serial number and guessing which columns are dates
  would need each cell's format (another request, or a much heavier response).
  **Changed by ADR 0128:** the date is no longer read as the cell shows it but as a
  serial number, and which cell is a date is said by its format; it arrives as `date`, `datetime` or `time`
  in any language. What follows of this point holds for the rest.
- An empty cell is null in every type, also in text: a spreadsheet does not distinguish an empty
  cell from an empty string, and giving `""` to some and null to others (those at the end of the row do not arrive)
  would depend on its place in the row. That is why the `binary` type is left out of the suite
  (`unsupportedTypes`): the "empty but not null" row it asks for does not exist in a spreadsheet. A
  binary is read, as base64 in text with the type corrected (tested).
- The provider omits the empty cells at the end of each row and the empty rows at the end: the
  table's width is that of the widest row, what is missing is null, and an empty row in the middle
  stays as a row of nulls (nothing is silently omitted).

**Caps.** The table's width is that of the widest row, with task 17's cap (1,000
columns, `MAX_ROW_CELLS`): going over is the source's `configuration`, not a store error. The
width is computed with a loop: with `Math.max(...)` a sheet of half a million rows overflowed
the stack (tested at that size). A batch is cut by rows and also by what its
already converted values weigh (`MAX_BATCH_CHARS`, 8 MiB, the file reader's cap): the
review added it, point 1. A text table's caps are defined only once, in
`@mixto/source-kit/limits`.

**A single read per load.** (ADR 0128 qualifies it: a sheet with numbers also asks for the
cells of its number columns, with their value and format, and compares each value with that of the
read; if they do not fit in one response it asks for them in chunks. What is delivered is still a single
read of values, or an error.) The whole range arrives in one response, and inference looks at those
same rows and delivers them: there is no second trip to the source. A spreadsheet that changes while it is
being read cannot give a table whose types do not match its rows (task 17 reads the file two
times because it goes through it in chunks). What is paid: the whole sheet fits in memory, with a cap of
16 MiB per response and the read's byte budget (`maxBytesRead`); going over is
`limit_exceeded`, never a cut sheet. That is why it does not declare `streaming`. A larger sheet is
loaded by ranges (the form allows it, and they are loaded as separate tables).

Inference, column names (empty and repeated ones get their own) and the conversion of
each value are those of task 17: they are used from the shared package (`@mixto/source-kit/cells`)
instead of writing another. The types the person corrects hold the same, and a value that does not fit its type is
`configuration` with the row and the column, never the value.

### 5. Read only, and what the connection test says

- It asks for a single permission, the read one, and never sends a request that is not `GET` (the exchange of
  the signature for the token is the only `POST`). The test checks it against the simulated provider,
  which counts the writes it receives and the permissions asked of it (once per token).
- The connection test does **not** stay with that permission: it asks for a second one, also read
  only, to warn whether the account can edit. It is point 8 further below (before it, `write_check` stayed
  `skipped` and the test said `unknown`, and the product did not write anyway because the load's
  token does not allow it).

### 6. Secrets

- The key goes in a multi-line `secret` field (the account's JSON file, like the
  warehouse one). The API and token addresses are readable, separate fields: changing them forces
  writing the credential again (ADR 0024), so a saved key is not sent to a destination
  someone else chose.
- What derives from the key (the signed request and the token) the vault does not know. **No error
  message repeats a response from the provider or anything that was sent to it**: the messages are
  fixed, the source one brings only the status and what was asked with fixed words, and `fetch`
  errors are discarded without their cause. It was tested by letting the provider repeat in its errors the
  key, the file and a token, through the connection test, opening, reading, preview
  and refresh, and searching for them in every output (errors, log, account row,
  audit, history and the page).
- The token travels in a header, never in an address. A redirect is not followed (the
  credential does not leave the chosen provider). With `http` only if the connection allows it.
- Changing the API address, the token one or `allowPlainHttp` of a saved connection, without
  sending the key again, is rejected (`secrets_required`): it is the app's rule for every readable
  field (`mergeConfig`), tested with this connector. Cost: `testSpreadsheet` too (it is readable)
  forces writing the key again.
- Destinations go through the network gate (task 4): the `resolve` step asks for each server
  (API and token) before calling.

### 7. A refresh that fails leaves the previous load whole

The guarantee is the store's (ADR 0091, point 6). Two ways of failing, both tested against the
real database and store (`resource-load-spreadsheet.test.ts`):

- **Before delivering rows** (the provider cuts the response, answers 5xx or 401/403/404, the
  sheet no longer exists, the spreadsheet stopped being shared): the connector throws on opening the read, before
  the store takes the name. The table, its account and its origin are not touched, the row stays
  `ready`, and the error reaches whoever asked for the refresh. Like the API with its first page.
- **Halfway through delivery** (a value of a later row does not fit the type the person
  confirmed): the store already loaded into a separate table, swaps it only if it finishes, and the row is left
  `failed` with the error. The previous table stays whole. The test uses a sheet of 12,000 rows
  with the bad value in the third batch of 5,000 and looks at the progress: at least one
  whole batch of rows went to the store before the failure (with a small sheet the error jumped on building the first
  batch, before the store received anything).

**What this assumes, and what happens if it fails:**

- That a cut response is not mistaken for a complete one: a cut body is never delivered
  (it fails as `unavailable`), and cut JSON is not read either. If the provider delivered a
  well-formed but incomplete response (a range trimmed without warning), the connector cannot
  know it: the table would be that read. What was there is not lost or corrupted; the new table is
  what the provider said.
- That the spreadsheet does not change while it is read: with a single response, what is read is a
  consistent snapshot of the range (what the provider guarantees per request).
- That `valueRenderOption`/`dateTimeRenderOption` behave as the provider's public documentation
  says. **It was not checked against a real spreadsheet** (the team provides it, see the PR): the
  simulated provider was written from that documentation. If the combination gave another form of
  dates or numbers, it is seen in the final check and the change fits in the adapter.

## For the tasks that follow

- **Another provider (online Excel).** Write its adapter; see point 2. Careful with what
  the connector assumes today: that the provider delivers the whole range in one response
  (`readGrid` returns `Grid`). A provider that only paginates needs to join the pages inside
  its adapter (with the same byte cap) or have `readGrid` deliver in chunks and the reader stop
  holding all rows in memory. That would change `reader.ts`, not the contract.
- **Choosing the sheet from a list.** Today it is written. A list would ask for a resource field with
  options that come from the source (another field type in the connector contract, which the team
  approves) or a catalog with its screen (ADR 0091). It goes to an issue if asked for.
- **Dates in another format.** Solved in ADR 0128: they are recognized by the cell's format.
- **Common HTTP client.** `http.ts` repeats the essentials of `connector-api/src/service.ts` (body
  cap, waiting on a 429, classes by status). It is worth extracting to a single place when there is a
  third HTTP connector, with the review that touching `packages/connectors/src/` asks for.
- **What two connectors share goes in `packages/source-kit`**, never in a connector: no
  connector depends on another (`scripts/independent-connectors.test.mjs` checks it). Today it has
  inference and cell conversion (`./cells`), a text table's caps (`./limits`)
  and a service account's key (`./service-account`). Task 22 (remote file) will
  also need the separate text reader that today lives in `connector-files` (`csv.ts`,
  `reader.ts`): it is moved there, an `exports` is not opened on the connector. See "Changes from the
  review", point 2.

## How it is tested (of task 23; what is of point 8 goes in its section)

- `packages/connector-online-spreadsheet`: the conformance suite (16 pass, 10 are skipped with their
  reason: the ten that only hold for SQL or for capabilities it does not declare) and 52 tests of its own:
  headers, types, uneven rows, dates, the range and names with quotes, corrected types,
  a change in the spreadsheet, read only (permission asked, zero writes, token in
  a header), each provider status with its class, the quota, the 429 that yields and the one that does not, the
  token rejected halfway, the cut response, malformed responses, the
  redirect, the byte cap, cancellation, the closed session, the credential and the secrets.
- `apps/web/src/server/resource-load-spreadsheet.test.ts` (22 tests, real database and store):
  loading, querying with SQL from a dataset, refreshing and seeing the change, the cache, the two ways of
  failing, permissions, the preview and secrets in every output.
- Walk `e2e/planilla.spec.ts`: the connection, the sheet, the preview with its types, the load,
  the dataset in the editor, a change in the spreadsheet and the refresh, a provider failure and the
  table that stays, the key that does not come back and that nothing was written.
- `imagen/caso.mjs`: inside the real image, it tests and saves the connection, loads the sheet and
  queries it (simulated source without imports in `imagen/fuente-simulada.mjs`, which checks who issues the
  request, who it goes to and that it asks for read only, but not the signature).

## Changes from the review

A review of its own (2026-11-21), in another session and from scratch, with Fable 5.2 and high
effort. Two serious findings, both of the phase, fixed in the review PR, each with a
test that fails without the fix. The minor ones go to an issue.

1. **A batch had no weight cap (criterion "Limits").** `reader.ts` cut the batch only by
   rows (`maxBatchRows`, 5,000 in a load). A text cell `1e999` is five characters in
   the sheet and, as a decimal, a thousand digits; inference gives it that type by itself. Measured against the
   simulated source: a sheet of 2,050 rows by 1,000 columns weighs 16.4 MB (it fits in the cap of
   16 MiB of the response) and came out in **a single batch of 2,050 million characters, with 2 GB of
   memory**. It fits in a real spreadsheet (two million cells), and whoever can
   edit the sheet can build it, without administering the connection, if the provider delivers that cell as text (not
   tested against the real one). Even if it did not: a real large number (up to
   1.8e308) arrives as a number, is written `1e+308` and weighs 309 digits as a decimal, some 40 times
   what was read. It is the case of another change, which the file reader already had solved and here it did not go
   through that reader. _Fix:_ the batch is also
   closed on reaching `MAX_BATCH_CHARS` (8 MiB) of converted values; `convert()` already
   said how much each row weighs and it was discarded. _Test:_ "un lote se corta también por lo que
   pesan sus valores ya convertidos" (`connector.test.ts`); without the fix it gives a batch of 40
   million characters where the cap is 8 MiB plus one row.

2. **The connector depended on two other connectors (criterion "Really universal").** The PR
   imported `@mixto/connector-files/cells` and `@mixto/connector-bigquery/credentials`, and for that
   added an `exports` line to the `package.json` of each. That breaks the criterion (outside
   the folder only `pnpm-lock.yaml` changes, connectors guide, section 4) and leaves three things
   broken: (a) removing a connector is no longer deleting its folder (ADR 0081): in a copy, without
   `packages/connector-bigquery` or without `packages/connector-files`, `pnpm install` fails with
   `ERR_PNPM_WORKSPACE_PKG_NOT_FOUND`; (b) the next connector that reuses something (task 22)
   would have to touch other connectors again; (c) a connector's `package.json` is not a sensitive
   route, and those lines decide which code of a connector another one loads. _Fix:_ a shared
   package, `packages/source-kit` (`@mixto/source-kit`), which declares only `@mixto/connectors`
   and depends on no connector or on the app. There `cells.ts` and its test (from
   `connector-files`) and `credentials.ts` (from
   `connector-bigquery`, now `service-account.ts`) were **moved**, with their history and without
   changing their logic. The caps `cells.ts` read from `csv.ts`
   (`Cell`, `MAX_CELL_CHARS`, `MAX_ROW_CELLS`, `MAX_ROW_CHARS`) and `MAX_BATCH_CHARS` (from
   `reader.ts`) went to `limits.ts` with the same values; `connector-files` exports them
   again from where they were, so none of its tests changed. The three connectors
   declare the package, and the two `exports` were removed. `packages/source-kit/src/` entered the
   sensitive routes: the connectors load it like their `src/`, and it reads a key.
   _Test:_ `scripts/independent-connectors.test.mjs` (runs in `pnpm test`): no connector
   declares an `@mixto/connector-*`, and in a copy of the repo it deletes each connector's folder, one
   at a time, and `pnpm install` has to pass with the others. Without the fix both fail.

   **Why a separate package and not subpaths of `@mixto/connectors`** (it would have avoided a new
   package and it is already in the sensitive routes): the contract package carries only contract. Cell
   inference and, above all, a service account's key (the credential of a
   family of providers) are pieces of connectors, not what the team approved as contract. The
   orchestrator decided it on 21-Nov-2026.

   **What is left out of this fix.** Rule 5 of `scripts/check-deps.mjs` (a
   connector's code does not go out to the network on its own) holds for `@mixto/connectors` and `@mixto/connector-*`,
   not yet for `@mixto/source-kit`; today the package opens no connection. Another change
   modifies that file and the rule is added in its review. The connectors guide
   (`docs/connectors/guide.md`, also of another change) does not yet name the shared package.
   The image test: on the task's branch, `scripts/image-affected.mjs` still runs
   only when `packages/connector-*` changes, and the moved code is no longer there. In main the rule
   goes the other way round since another change (it runs unless everything that changed is exempt), and with it a
   change in `packages/source-kit/src/` does run the image (checked with main's script). The
   gap closes when merging the branch with main, which is what the local control tests. The
   image test was run with the new package: 7 pass, and the shared code is left inside the
   built server even if the app does not declare the package.

**What was looked at and is fine.** The network, the caps and the waits, with reproductions of its own
against the simulated source and a raw server; secrets, permissions and the contract, reading
the code and running the builder's tests and the suite, without a new probe:

- **Network.** A metadata destination in the API or token address is rejected in the
  `resolve` step; a redirect from the provider to an internal destination is not followed (`configuration`). The
  spreadsheet, the sheet and the range do not build another address: the spreadsheet has to be an identifier
  or an address of the provider, the range matches a fixed form, and the sheet name always travels
  quoted and encoded (`..`, `/`, `?`, `#`, `%2e` arrive as text of the range).
- **Caps and waits.** A response that drips endlessly is cut with the caller's deadline (class
  `timeout`) or on closing the session, and leaves no live request. A declared size smaller than what
  arrives, or larger, never gives a table (`unavailable`). Without a declared size and bigger than the
  cap, it cuts with `limit_exceeded` without reading it whole (the server got to send 20 MiB of 400).
  The network gate does not ask for compression, so the cap counts the bytes that travel.
- **Secrets, permissions, contract.** The messages are fixed; there is no new route, screen or document;
  `packages/connectors/src/` did not change. The suite gives 16 pass and 10 skipped, each with
  a true reason.
- **What remains as minor: the event loop.** Inference goes through the whole sheet at
  once, without yielding the thread. With the worst response that fits in 16 MiB (a row of 1,000 columns and
  5.6 million empty rows) opening the read blocked the process 5.9 seconds (measured); in that
  stretch neither the deadline nor cancellation cut, and once the stretch is over they do. A real spreadsheet does not
  get there (its cell cap gives, at most, tens of milliseconds): it takes a provider
  that lies, and the provider's address is fixed by whoever administers the connection and knows the
  key. That is why it is minor and not "it hangs": it is bounded by the byte cap and whoever only edits a
  sheet does not reach it. The fix is yielding the thread every so many rows while inferring.
- **Agnosticism.** The provider's name is only in the connector's folder. The app test
  and the walk live outside the folder, like those of task 28: they are new files, they
  change none, and they use the generic screen and routes.

**`write_check` stayed `unknown` when the task went in, and the team decided to really warn (22-Nov-2026): see point 8, further below.** What the review said: according to the
provider's public documentation, with the permission to read spreadsheets there is no complete way
of knowing whether the account can edit: the data is in the files API (`capabilities.canEdit`),
which does not accept that permission, and the spreadsheets API only says it for protected ranges. `unknown`
is what point 7 of ADR 0066 asks ("could not be found out"), and the screen says so ("Could not
check whether the credential can write"). The F1 criterion asks to warn when the
credential can write: here the token the product uses can never write, but the
key could ask for another, broader one if the account is an editor. Knowing it requires asking for a second
permission (that of reading the files' data) only for the connection test. It is left for the team.

**What is not demonstrated until the check with the team's spreadsheet.** The simulated source
was compared with the provider's public documentation (the route and parameters of the read, the
two value and date options, A1 notation, the exchange of the signed request, the accepted
permissions) and matches in what the connector uses. It cannot be checked without the real provider:

- That a sheet name with a single quote is written by doubling the quote. The documentation only
  shows the name in quotes, without saying how a quote inside is escaped; the simulator
  accepts what the connector sends.
- That the whole sheet, asked for only with its quoted name, is the sheet and not a range with the
  same name. The documentation says that in quotes it is the sheet; it was not tested.
- The exact form of dates with `FORMATTED_STRING` (it depends on the spreadsheet's language) and the
  error statuses (the errors documentation names 400, 500 and 503; the quotas one, 429; the simulator's 403
  and 404 come from the general form of the API). A cell with a formula error arrives
  as text (`#DIV/0!`) and leaves the column as text; it is not simulated.
- That a large sheet responds within the provider's deadline (it cuts at 180 seconds and
  recommends 2 MB responses): the connector reads up to 16 MiB in one request.

## Point 8: the connection test warns if the account can edit

Status of this section: accepted, reviewed (two serious findings, fixed: see "Changes from the
review of point 8", at the end). Team decision of 22-Nov-2026 on the F1 criterion
"Read only": the connection test has to **warn** when the credential can
write. According to the review of the point above, with the permission to read spreadsheets there is no complete
way of knowing it: the data is in the provider's files API, which does not accept that permission.

### What is done

- **A second permission, only for the connection test.** `drive.metadata.readonly` (`FILES_SCOPE`):
  seeing the data of the files shared with the account, not their content. It is read only and the
  smallest that delivers `capabilities.canEdit`. It goes with **its own token**: the signed request is
  exchanged twice, once for each permission, and the tokens are not mixed. The one used by the load, the
  preview and the refresh still asks only for `spreadsheets.readonly`, and the connection test
  is the only path that reaches the token of the second permission. The simulated provider rejects with
  403 the token that does not correspond to each API (the spreadsheets one with the files token and vice versa),
  so the separation is not just a promise of the connector.
- **What it looks at.** `not_detected` is the complete check of ADR 0066, point 7, not "the test
  spreadsheet is not edited". First the test spreadsheet, if there is one (`files.get` with
  `fields=capabilities/canEdit`: it is what the person chose, and it is checked even if the account sees more
  files than the cap), and then **all the spreadsheets the account sees** (`files.list`, only those
  of spreadsheet type, by pages, also those of shared drives and those in the
  trash, which stay shared with the account; this last one the review added):
  - any one can be edited: `detected`, and no more is asked;
  - all were seen and none is editable: `not_detected`;
  - anything else: `unknown` with its reason (below).
    It also serves without a test spreadsheet. An account that sees **no** spreadsheet gives `unknown`
    (without a reason), not `not_detected`: nothing was looked at (like the warehouse without tables).
    That is why an account that reads the test spreadsheet but is an editor of another comes out as
    `detected`: it is the account that can write, and the product cannot ensure it will not use
    the other.
- **Nothing of what is seen comes out.** The request asks only for `capabilities/canEdit` (with
  `nextPageToken` and `incompleteSearch` in the listing): neither the name, nor the identifier, nor the
  address of any spreadsheet is asked for, much less saved. In the result, the log, the
  history and the audit only `detected`, `not_detected` or `unknown` with its error class come out.
  There is a test that searches for the identifier and the name of the spreadsheets in all that.
- **The cap and the deadline belong to the connection, they are not fixed in the code.** Two readable,
  advanced fields: `writeCheckMaxFiles` (how many spreadsheets it looks at; by default 500, from 1 to 5,000) and
  `writeCheckMaxSeconds` (how long the check lasts; by default 10, from 1 to 20: the maximum was 60 and
  the review lowered it, so that it fits in the test's deadline in the app). The default
  values are manifest constants (`WRITE_CHECK_MAX_FILES`, `WRITE_CHECK_MAX_SECONDS`) and the
  contract rejects a value outside its range before it reaches the connector. More spreadsheets than the cap
  with none editable is `unknown` (`limit_exceeded`), never `not_detected`. The deadline belongs to the
  check, apart from that of the whole test: if it expires, `unknown` (`timeout`) and the test goes on.
  Canceling the test, on the other hand, comes out canceled, as in any other step. They were made fields
  (and not a factory option, like the warehouse's deadline) because the app creates the factory without
  options, and so an installation with many spreadsheets adjusts it without touching code. Cost: like every
  readable field, changing them in a saved connection forces writing the key again (ADR 0024).

### When it is not found out

`unknown`, `ok: true` and the `write_check` step `skipped` **with its reason** (the error class and its
original message in `error`). It happens if the second permission is not granted (`permission`; the token
exchange rejected), if the files API is not enabled in the account's project (403,
`permission`: it is the realistic case of a service account), if it does not respond or responds badly
(`unavailable`, `timeout`), if it asks to wait endlessly, if the address is not allowed
(`configuration`), if the account sees no spreadsheet (without a reason), if the edit data is not yes or no, if the provider does not say the search was
complete (it says it was left incomplete, does not say it or says something else) or if there are more spreadsheets than the cap. In no case is `not_detected` said without having seen,
and none of these failures brings down the test or the connection: it can be opened and read all the same.

The reason goes in the `error` of a step that did not fail (`skipped`). The shape of `TestStepResult` allows it
and the screen already shows it, but the contract's comment says "why it failed, when it
failed". **It is a proposal** and stays for the next round of the contract, which the team approves (see
"For the tasks that follow").

### The new address: `driveUrl`

The files API is another server than the spreadsheets one, so the connection adds a readable,
advanced field, `driveUrl` (empty: the public address). Like every readable field, changing it in a
saved connection forces writing the key again (ADR 0024, `mergeConfig`). Being an
address the credential travels to:

- It goes through the network gate (task 4) **before asking for the token**: an address the installation
  does not allow (a private network, the metadata) receives nothing, not even the token. Only `https`, or `http` if
  the connection allows unencrypted addresses; without user, without parameters; a redirect is not
  followed. All the same as the API and token addresses, with the same function.
- It does not go in `session.targets`: those destinations are resolved in the `resolve` step and a files
  server that cannot be reached cannot bring down the test or the load. It is only checked on using it.
- A badly written address only spoils the check (`unknown`), not the reading.
- **Version of what is saved: it goes up to 2.** The connection's fields changed, so the rule asks for
  version and conversion. The conversion from 1 to 2 changes nothing (`{ 1: {} }`): `driveUrl` is optional
  and without a value uses the public address. The harness brings a saved example of version 1 and the
  test reads what is saved with 1 and with 2. The version of what is saved is also noted in the
  origin of the tables loaded from now on (`settingsVersion: 2`); those already there are
  converted on being read, as always.

### The warning's text

Without touching the contract, the warning is the app's generic text `connections.test.write.detected`
(es and en), which **changed** so that it is true for all the connectors that today say `detected`:
"This credential can write to the source. Mixto Lab only reads, but the credential is the only
guarantee: use a read-only one (create another or, if the source is shared with the account, share it
only as a reader)." It was checked against each: Postgres (the role can write: create another read-only
one), the warehouse (the account can write to a table: create another), the queryable API (the
service announces methods that write: another read-only credential) and the online spreadsheet
(the account is an editor: share it only as a reader). The help of the test spreadsheet field,
which is the connector's (es and en), says that the test asks for the second permission and why. A
text of the spreadsheet's own ("this account can edit the spreadsheet: share it as a reader") would need
a place in the contract for a text per connector; it stays for the next round.

### What this assumes, and what happens if it fails

- That, with `drive.metadata.readonly`, the files API delivers `capabilities.canEdit` and lets
  list with `corpora=allDrives`. According to its public documentation it is so; **it was not checked against
  a real spreadsheet** (the simulator was written from that documentation). If it were not so, the
  response does not bring the data, and that is `unknown`, never `not_detected`.
- That what the API lists is up to date: a spreadsheet shared as editor seconds ago
  might not appear yet. It is the usual proviso of ADR 0066: `not_detected` is a
  complete check, not a guarantee.
- That the provider does not limit the list silently. Only `incompleteSearch: false` counts as a
  complete list; without the data, or with any other value, it is `unknown`. If the real API did not
  send the data when the search was complete, the test would always say `unknown` of a reader
  account (never an extra `not_detected`): it is seen in the check.
- That the list brings everything the account can edit. It is not checked for a spreadsheet that
  the account only reaches **through a link** ("anyone with the link can edit") or **through a
  group**: according to the documentation, one shared by link does not appear in the list until the
  account opens it. The test spreadsheet is asked about one by one, so that one is seen; another
  loaded later as a resource, not. If it fails, the test says `not_detected` of an account that could
  edit that spreadsheet; the product does not write all the same, because the load's token does not allow it. The
  review noted it and it goes to the check.
- That `capabilities.canEdit` tells the truth about a spreadsheet in the trash. The review looks at it
  (before it was left out); if the provider marked it editable without it being so, the cost is one warning
  too many, never one too few.
- Nothing is lost or corrupted: the check only reads, and if it fails the connection stays as it was.

### What the team has to do in the check with the real spreadsheet

1. In the console of the service account's project, **enable the files API** (Google
   Drive API). If not, the test gives `unknown` with `permission`, and it is the case expected to be seen.
2. With a spreadsheet shared **only as a reader** with the service account: create the connection
   with the key and that spreadsheet as "Spreadsheet to test with", and test. It must come out "No
   write permission was found for this credential" (`not_detected`).
3. Change that spreadsheet's permission to **editor** (or share another as editor) and test
   again: it must come out "This credential can write to the source…" with the advice to share it
   only as a reader (`detected`).
4. Remove the account from the list of spreadsheets, or leave the files API disabled: it must come out
   "Could not check whether the credential can write" with the reason, and the connection must be able to
   load all the same.
5. Look that there are not many foreign spreadsheets in the service account's list: the check looks at
   up to 500 and, if there are more with none editable, it says `unknown`.
6. Along the way, leave in a record what `files.list` returned with `corpora=allDrives` and
   `supportsAllDrives=true` (only whether it brings `capabilities.canEdit` and `incompleteSearch`, without
   names), because it is what most depends on the real API.
7. (From the review.) Share a spreadsheet as editor **by link** and another **with a group** the
   account belongs to, without opening them, and test: note whether `detected` comes out. And send to the
   trash a spreadsheet shared as editor: it must still come out `detected`.

### For the tasks that follow

- **Contract (next round, the team approves it).** Two things this fix could not do without
  touching it: a place for the reason of an `unknown` (today it goes in the `error` of a `skipped` step,
  against the comment of `TestStepResult.error`), and a warning text per connector (today it
  is the app's generic one).
- **Another provider.** `checkWrite` is part of `ProviderSession`: a new adapter implements it
  with its own (it returns `detected` or `not_detected`, or throws a `SourceError`) and the connector stays
  the same. A provider that cannot know it throws `configuration` or `unavailable`.
- **The app's deadline.** The connection test has its own deadline (`CONNECTION_TEST_TIMEOUT_MS`,
  30 s). The previous steps plus the check's 10 s fit, but if a slow source spends almost
  all of them, the app's deadline cuts the whole test (`timeout`) instead of leaving the check
  `unknown`: nothing is lost or corrupted, it is the same cut as any other step. The field's maximum
  (20 s, `WRITE_CHECK_SECONDS_CEILING`) leaves a third of that deadline for the previous
  steps, and an app test compares it with `CONNECTION_TEST_TIMEOUT_MS`: whoever changes one of the
  two numbers sees it in red. **For the next round of the contract:** that the test's context
  carry its deadline, and the connector bound the check with what is left instead of a number of its own.
- **The harness.** It delivers an editor account (`writer`) and one that reads the suite's spreadsheet and
  edits another (`partialWriter`): the suite checks that the test never says `not_detected` of them.

### Changes from the review of point 8

A review of its own, on 2026-11-22, in another session and from scratch, with Fable 5.2 and
high effort. It came out with two serious findings, fixed here, each with a test that fails
without its fix.

**Serious 1 (of the phase): the check's deadline did not cover the question for the files
server's name.**

- **What was happening.** Before asking for the token of the second permission, the adapter passes `driveUrl` through the
  network gate (`network.endpoint`). That call does not receive the signal, and was awaited as is: neither
  the check's deadline (`writeCheckMaxSeconds`) nor cancellation cut it. With a name that
  does not resolve, what cut was the gate's deadline (30 s), which is the same as that of the
  connection test in the app: the whole test failed with "took too long" and the connection was marked
  as tested with failure, although connecting, identifying and reading had passed. The condition says that, if the provider does not respond, the test says `unknown` and the connection is used all the same.
  It is the same serious one of the warehouse in ADR 0066 ("the check had no time of its own"), by another
  path.
- **Reproduced.** In the connector, with the real gate and a resolver that does not answer: the
  test does not return (neither with `writeCheckMaxSeconds: 1`, nor on canceling). In the app, with a test
  deadline of 3 s: `testConnection` throws `timeout` and leaves `lastTestOk` false.
- **The fix.** The wait for `network.endpoint` does not go past the check's deadline or
  cancellation (`untilAborted`, the same wait the `resolve` step already used, now in `http.ts`
  for both). That also means the wait no longer leaves a rejection unhandled if the signal came already cut.
  What it assumes: the question for the name stays alive until the gate's deadline, without anyone
  awaiting it; it saves nothing and what it delivers is discarded. Cutting it for real asks that
  `ConnectorNetwork.endpoint` receive the signal, which is changing the contract.
- **The tests.** `connector.test.ts`, "el nombre del servidor de archivos no se resuelve nunca":
  it comes out `unknown` with `timeout` and the whole report, and whoever cancels receives their reason. The
  cancellation fires when the resolver receives the question, not with a clock.

**Serious 2 (of the phase): `not_detected` without looking at the spreadsheets in the trash.**

- **What was happening.** The list was asked for with `trashed=false`. A spreadsheet in the trash stays
  shared with the account until it is deleted for good, and the list delivers it unless excluded.
  An account that reads one spreadsheet and edits another that is in the trash came out
  `not_detected`: "no write permission was found" was said without having looked at everything
  the source lets one look at (ADR 0066, point 7, and what the orchestrator decided for this fix:
  `not_detected` is a complete check of what the account sees).
- **The fix.** The search no longer excludes the trash. The simulated provider learned the same
  as the public interface: without `trashed` in the search it also brings what is in the trash, and with
  `trashed=false` it leaves it out.
- **The test.** `connector.test.ts`, "una planilla que la cuenta edita y está en la papelera
  también cuenta". Without the fix it gives `not_detected`.
- **What it assumes.** That an editor account can write to a spreadsheet in the trash
  (not checked against the real provider). If it could not, the warning is superfluous, and superfluous is the
  safe side. It goes to the check.

**What was run and gave no failure.** A redirect from the files API (301, 302, 303, 307 and
308 to another server: it receives no request and comes out `unknown`); a body that stays
halfway without cutting (the check's deadline cuts it); changing only `driveUrl` in a saved
connection without writing the key (it is rejected); a connection saved with version 1 and without the
new fields (it is tested, loads and refreshes); and the adapter's mutations (without a cap, without
`incompleteSearch`, accepting a missing edit data, the wrong token, without the network
gate, only the first page, without the deadline): each goes red.

**Minor ones, not fixed here** (they go to an issue; two were fixed afterwards, below): no test
watches the shared drives parameters or a redirect from the files API;
the cancel test uses a 150 ms clock and the "does not respond" one measures time; the
reason of a skipped step is seen in red; and this ADR said `configuration` where the account without
spreadsheets gives no reason (corrected above).

**Two minor ones added after the review** (requested by the orchestrator, the same day, before
the control), each with a test that fails without the change:

- **The field's maximum deadline fitted badly in the test's.** `writeCheckMaxSeconds` accepted up to
  60 s and the app's connection test is cut at 30 (`CONNECTION_TEST_TIMEOUT_MS`). With 30 or
  more and the files API not responding, the whole test failed by deadline and the connection was
  marked with failure, instead of saying `unknown` (reproduced at scale: 3 s of check against 1.5 s
  of test). The maximum goes down to 20 s (`WRITE_CHECK_SECONDS_CEILING`). The app's deadline is not
  configured (it is a constant of `connections.ts`; `testTimeoutMs` is only for tests) and the
  connector cannot read it without it going in the contract, so the number is written in the
  manifest and an app test ties it (`resource-load-spreadsheet.test.ts`): the field's maximum
  does not exceed two thirds of the test's deadline. What it assumes: that resolving, connecting,
  identifying and reading fit in the remaining third; if not, the app's deadline cuts, without losing
  anything. There were no saved connections with more than 20: the field is not yet in main.
- **`incompleteSearch` fails closed.** Before only `true` counted as incomplete, and a response
  without the data was taken as complete. Now only `false` counts as complete: without the data, or with
  any other value, it is `unknown` (`unavailable`), never `not_detected`. It is the same rule that already
  held for the edit data. Tests in `connector.test.ts` (without the data, with a text and empty);
  the edit-data and next-page tests now carry `incompleteSearch: false`
  to keep watching their own. It stays as it was that an incomplete list with an editable
  spreadsheet gives `unknown` and not `detected`: looking first at the spreadsheets and then at whether the list is
  whole would give the warning in that case too, and it goes with the minor ones.
