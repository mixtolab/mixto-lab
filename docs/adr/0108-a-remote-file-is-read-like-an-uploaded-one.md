# 0108. Remote file: a link, a cloud folder or an object store, read like an uploaded file

Phase and task: F1

Date: 2026-11-22. Status: accepted, reviewed. Task 22 of F1 (N4). It touches sensitive routes
(`packages/connector-*/src/` and `packages/source-kit/src/`: it opens connections, stores credentials
and signs requests) and went through its own review: four serious findings, all fixed, three of them in
the workbook reader (see "Changes from the review"). Anything marked as a proposal was not requested.

The request: a file that lives elsewhere (at a link, in a cloud folder or in an object store) can be
queried with SQL and gives the same table as the same file uploaded. CSV and Excel go through the same
reader as an uploaded file, not a copy. Read-only, only on what the person chose, with the narrowest
permission. Internal destinations are rejected by task 4's validation, including after redirects, and
metadata addresses always. Credentials are stored as secrets (task 3) and never leave.

**Note (24-Nov-2026).** "Internal destination" follows the installation's rule (team decision in the
review of boundary F1-4, carried out by another change). The installation's own services (ADR 0121) and
metadata addresses are always rejected. The rest of the private network follows
`CONNECTOR_PRIVATE_NETWORKS`, which is open by default. So a link or store without credentials reads as
a table whatever an unauthenticated internal service serves, and the installer closes that with `deny`
or a list of ranges. The test with the default rule and the installation guide go in another change.

## Decision

### 1. A new connector, not the files one

`packages/connector-remote-file` (id `remote-file`, family `tabular`). The files connector reads what a
person **uploads** (`resource.upload`); this one reads what **a resource's options name**, without a
catalog (`readsByOptions`, ADR 0091). They are two different paths in the app: merging them into one
connector would force the files one to access the network and declare credentials it does not use. With
two, task 28's resources screen, load, query and refresh work without touching the app.

A connection is **one place** at a provider: a link (to a file or a folder), a bucket and folder in an
object store, or a cloud folder shared with a service account. Provider-specific code lives in an
adapter (`FileProvider`, `provider.ts`), as in the spreadsheet connector (ADR 0095): how it
authenticates, which servers it calls, how it finds the file and what each error says. The rest of the
connector knows nothing about any provider. Each provider's name appears only inside the connector's
folder, which declares its platforms in `package.json`.

### 2. The same reader, not a copy

Text file reading (`csv.ts`, `reader.ts` and the read options) moved from `connector-files` to
`@mixto/source-kit` (`csv`, `file-reader`, `file-options`). Both connectors call it the same way: the
files one with the upload; this one with the remote file presented as an upload's content
(`UploadedContent`, `content.ts`), downloaded while it is read. There is no copy of the reader or of the
file.

An Excel workbook too: `readFile` receives the file's kind (`kind`: text or workbook) and, for a
workbook, takes its rows from the workbook reader (point 9) instead of the CSV one. From there, type
inference, value conversion, caps and batches are the same (`readRows`). The kind comes from the name's
extension (`fileKindOf`), or the format the resource chooses.

The text check (the uploads one, ADR 0100: `looksLikeText` over the first 8 KiB, with the encodings the
reading declares) is also the same: `textChecked` (`@mixto/source-kit/file-reader`) applies it to the
start of the content before delivering a byte. A workbook does not go through it (it is not text): its
reader checks it, rejecting anything that is not a workbook.

The app proves it is the same reader: the same bytes, uploaded via the files connector and read by this
one, give the same table queried with SQL, with the same column types; for a CSV and a workbook, by
link, store and cloud folder. The same non-text bytes are rejected by both paths. A walkthrough uploads
a two-sheet workbook through the files screen and loads the second sheet. The image case (proposal: the
plan asked only for the case) loads a CSV and a workbook with the same rows inside the real image,
verifying the reader's dependencies ship in it.

### 3. Both downloads in one read must match

Text reading goes over the file twice when it has to infer types: once to examine them, once to deliver
the rows. A remote file is downloaded twice, and it can change in between. Unchecked, the table would
get one version's types and another's rows.

`remoteContent` keeps a fingerprint (SHA-256) of each 256 KiB block. The first download to complete a
block sets its fingerprint, and the file's end if it reaches it. A download passing a block that already
has a fingerprint holds it until complete, compares it and only then delivers it; if it does not match,
or there is more data or the file ends early, it fails with `unavailable` ("The file changed while it
was being read") without delivering that block. So the reader always receives the first download's
content, even when the second is cut early because it already has the requested rows.

The person loading gets the error and the previous table stays intact: the load changes the table only
if it completes (ADR 0091, ADR 0069). The app tests it with a file of several blocks that changes in a
later block, looking at the table with SQL after the failure.

Assumption: an unchanged file yields the same bytes on both downloads. If a server returns different
bytes for the same file (for example a CSV generated per request), the load always fails with that
message; nothing is ever lost or mixed.

### 4. The link is a secret, and the connection chooses the folder

A shared link is a credential: whoever has it can read the file. A resource's options are stored in
clear and displayed (`resource-load`, `listResourceTables`), so the link cannot be an option: it is a
secret connection field (`link`, encrypted like every secret, task 3). One connection per link.

- **Link to a file**: the resource names none.
- **Link to a folder**: a link ending in `/` with no parameters. The resource names the file inside it
  (`ventas.csv`, `2031/ventas.csv`).

The name a resource gives is checked without touching the network (`paths.ts`): parts separated by `/`,
none empty, none `.` or `..`, without `\` or control characters, without a leading `/` and at most 1024
bytes. Each part is fully encoded (`encodePart`, which also encodes `! ' ( ) *`), and the resulting
address must stay inside the link's folder, on the same server.

**With a folder link, the test file is the only evidence that the link works.** The folder is not listed
(a server sharing by link has no reason to allow it), so identification reads the first byte of the
connection's test file, and every read does so on opening. If that file is gone, every read fails as
`authentication`, with a message saying the link may be wrong, expired or no longer shared, or that the
test file is no longer in the folder. Without a test file, identification only checks that the server
responds. The plan did not settle this; if it goes wrong, nothing gets read, never the wrong thing, and
no table is lost.

No error, log or result repeats the link's path or parameters, where the secret lives. At most the file
name and server are named: when the network gate blocks a destination, it says which server it rejected.

### 5. A redirect is followed through the gate, hop by hop

The network gate (ADR 0025) follows redirects itself, checking each destination. This connector
nevertheless requests them unfollowed (`redirect: "manual"`) and follows each hop itself with a new
request through the gate, for two reasons: to check that each hop uses `https` (or `http` only if the
connection allows it) with no user or password, and to count hops (at most five). A hop into an internal
network or to a metadata address is rejected by the gate like the first request: `configuration`, "That
destination is not allowed". Metadata and link-local addresses are always rejected, even if the
installation allows its internal network.

A compressed response (`content-encoding` other than `identity`) is rejected: the gate neither requests
nor decompresses it, and reading it would mean reading bytes that are not the file. A file larger than
`maxBytesRead` fails before being read if it declares its size, or on exceeding it otherwise; it is
never delivered truncated.

### 6. The object store: our own signing, `GET` only, fixed bucket and folder

An object store with the S3 interface (offered by several stores besides the one it is named after). The
connection keeps the service address (no default: the person types it), the region, the bucket, the
folder and the access key with its secret, both as secrets.

- **Signing is our own code** (`sigv4.ts`, Signature Version 4, with `node:crypto`), not the provider's
  SDK: the SDK opens its own connections and would bypass the network gate. It is security code, so
  `sigv4.test.ts` tests it against **the published examples** (from the store's documentation and the
  signature's public test suite), not just the simulated source. The simulated source also verifies the
  signature with a separate implementation, built from what arrives over the network: proving that what
  was signed is what was sent.
- **`GET` only**, never a listing: identification requests the first byte of a fixed name in the folder
  (`.mixto-connection-check`, `Range: bytes=0-0`), and whether it does not exist or cannot be read, the
  response still shows that the key works. The connection's test file is read the same way, one byte.
- **The connection fixes the bucket and the folder.** The name a resource asks for is checked (point 4)
  and always looked up inside the folder; a folder containing `..`, empty parts or control characters is
  not accepted.
- **The minimum permission is `s3:GetObject` on `contenedor/carpeta/*`.** With it alone, a nonexistent
  file returns "access denied" (the store does not reveal existence to someone who cannot list), and the
  error explains this. Adding `s3:ListBucket` restricted to that folder makes a missing file report as
  such. The minimal policy:

  ```json
  {
    "Version": "2012-10-17",
    "Statement": [
      {
        "Effect": "Allow",
        "Action": "s3:GetObject",
        "Resource": "arn:aws:s3:::contenedor/carpeta/*"
      }
    ]
  }
  ```

- **Store redirects are not followed**: the signature is for one server.
- **Only the code of an error response is examined** (`<Code>`), against a fixed list; the rest
  (message, requested key) never appears in any error.

### 7. The write warning says `unknown` with a link and with a store

Neither a link nor the S3 interface offers a read-only way to ask whether the credential can write: you
would have to try. A link may allow editing on the provider's site, and a key may have more permissions
than are used. The connection test skips `write_check` and reports `writeAccess: "unknown"`, and the
interface warns as for any `unknown`. In any case, the connector never sends a write request.

### 8. The cloud folder: `drive.readonly` and its two limits

Team decision (22-Nov-2026): a Google Drive folder, read with a service account and the
permission `drive.readonly`, with two limits. The adapter is `providers/drive.ts`.

- **The account sees only what is shared with it.** A service account sees nobody's files: the person
  shares the folder with it. The key field's help tells them to share only that folder, as a reader. An
  unshared folder responds as nonexistent, and the error says so: `permission`, "The folder is not
  shared with the account".
- **The connection fixes the folder and reads only what is directly in it.** The connection keeps the
  folder's identifier. The name a resource asks for has a single part (no `/`): there are no subfolders.
  It is searched for among files whose parent is that folder
  (`'carpeta' in parents and name = '…' and trashed = false`), so a same-named file in another folder
  the account can also see is not found. A subfolder, a shortcut (it could lead anywhere) and a
  service-native document (not a downloadable file) are rejected with their own messages; so are two
  files with the same name in the folder, rather than picking one.
- **The search walks all its pages.** The provider may return short or empty pages before the end, so
  the first is not enough: `nextPageToken` is followed (up to 50 pages), stopping at the second file
  with that name. Only a search the provider declares complete (`incompleteSearch: false`) is trusted;
  otherwise the read fails as `unavailable` rather than reporting the file missing or picking one of two
  duplicates.
- **Authentication**: the account's key signs a request (JWT, RS256) that the provider exchanges for a
  short-lived access token, with the same credential as the spreadsheet connector and the warehouse one
  (`@mixto/source-kit/service-account`). With `drive.readonly` the provider rejects every write even if
  the account is an editor.
- **Write access can be determined here**: with the same read token, the connection test checks whether
  the account can edit the folder and, if not, each file it sees, up to 1000 (`MAX_WRITE_CHECK_FILES`,
  as in the spreadsheet connector). If it can edit any, `detected`; if the provider does not say the
  list is complete, or the account sees more files than the cap, the step fails and the warning stays
  `unknown`.
- **The API and token addresses** are advanced fields, with the public one by default, as in the
  spreadsheet and warehouse connectors (proposal: the plan did not ask for them; the simulated source
  and custom proxies use them). They go through the network gate like any other: a metadata address is
  always rejected, and an internal one if the installation does not allow it. Neither the token
  exchange, the API nor the download follows redirects: the signed request only goes to the token
  address, and the token only to the API's. Changing either one in a saved connection requires
  re-entering the key (the app's rule for every readable field, `mergeConfig` in
  `apps/web/src/server/connections.ts`): a saved key is never used against a different destination.

The simulated source (`testing/simulated-drive.ts`) verifies each request's signature, issues tokens
with the requested permission and returns to each account only what was shared with it, with invented
accounts, folders and files. The tests (`drive.test.ts`) demonstrate the two limits against it: an
unshared folder, a same-named file in another folder, one in a subfolder, a shortcut and a
service-native document are not read, and none is downloaded; a name with folders never even reaches the
provider. Also that the requested permission is always `drive.readonly`, that no method other than `GET`
is ever sent (except the token exchange `POST`), and that neither the key, a request signature nor a
token appears in any error, report, result or log, not even when a token expires and another is
requested. And destinations: a metadata or internal address does not get past `resolve`, redirects of
the token exchange, API or content are not followed (a destination counting what reaches it receives
nothing), and a listing in short or empty pages, or one the provider does not declare complete, never
makes an existing file look missing. Conformance also runs against it.

### 9. Excel: our own reader in `source-kit`

Team decision (22-Nov-2026, option A): the workbook reader (`.xlsx`) is our own, in
`@mixto/source-kit/workbook`, on two small dependencies: `fflate@0.8.3` (decompression) and
`saxes@6.0.0` (streaming XML), with `xmlchars@2.2.0`, which `saxes` brings. **It is an approved
deviation from the plan**, which asked for "a known library" to read Excel. Why, from what was reviewed
on 22-Nov-2026:

- `read-excel-file@9.3.14`, the only one that met the plan and passed `pnpm check:supply`, reads the
  whole workbook into memory with no cap on decompressed size: a small malicious file expands to
  gigabytes, and preventing that would mean checking the zip from outside before passing it in. It also
  releases versions almost daily.
- `exceljs@4.4.0` does not pass `pnpm check:supply` (undeclared licenses in its dependencies and a security
  advisory; they are 193 packages), and `xlsx@0.18.5` has an unfixed high advisory in the registry.
- With our own reader, the caps (decompressed size, shared strings and columns) stay in our hands, with
  three packages in all and no temporary files.

Zip and XML do use known libraries; our own code is the format-specific part: which parts are read and
how each cell is rendered. That code is the risk; so as not to test it only against workbooks built by
the tests, one of them reads a workbook made with LibreOffice with invented data
(`testing/fixtures/libro-de-ventas.xlsx`, with its `.fods` source next to it).

- **The zip** (`zip.ts`) is read from its index at the end of the file, which is why the whole workbook
  is held in memory, with a cap (`MAX_WORKBOOK_BYTES`, 100 MiB). zip64, multiple disks, encryption,
  methods other than store or deflate, repeated names and parts extending beyond the file are rejected.
  Decompressed data is not retained: it is inflated 4 KiB of compressed data at a time (at most about 4
  MiB out) and counted against the part's declared size and its cap; at the end its CRC-32 is checked,
  including the sheet's, which is read to the end even if its cells end earlier (review). A workbook
  that claims to be small but inflates large fails as soon as it exceeds, never later.
- **The XML** is streamed twice (infer and deliver), like a CSV. A `DOCTYPE` is rejected (no entities,
  no expansion). Everything the XML reader retains has a cap (review): what it accumulates before
  emitting, counted from its last emission rather than by `<`; element nesting depth (100 levels); and
  the combined size of names and attributes of open elements.
- **The caps**: decompressed, 1 GiB per sheet, 16 MiB per workbook-describing part and 256 MiB of shared
  strings; 1,000,000 shared strings and 32 Mi characters in total; 100,000 cell formats; and the per-row
  and per-value caps, the same as in a CSV (1000 columns, 1,000,000 characters per value, 8 MiB per
  row).
- **Each cell** yields the text the sheet would give saved as CSV: text as is, numbers with a decimal
  point (the options' decimal separator does not apply to workbooks), `true` or `false`, a formula error
  as its text. A formula has the value the spreadsheet saved as its result: nothing is computed. A
  number with a date or time format is written as a date, datetime or time, **without a time zone** (the
  spreadsheet does not keep one), counting from 1900 or 1904 depending on the workbook, including the
  nonexistent 29 February 1900. A row with no values is not a row, like a blank line.
- **Which sheet**: the one the `sheet` option names, or the first visible one.
- **It yields the thread** every 512 KiB of XML: it is all in-memory work, and otherwise a large sheet
  would block everything else, even cancellation.

The files connector adds `.xlsx` to what it accepts and the `sheet` field to its options: its stored
options version goes to 2, with the conversion from 1 (it adds an optional field) and its test. It
declares it binary (not among its text uploads), so the platform does not check it as text.
`pnpm-lock.yaml` was changed only for those three dependencies and the entry of the new connector;
`pnpm check:supply` and `pnpm sbom` pass.

### 10. A common HTTP client in `source-kit` (proposal)

It was not requested: the client could have lived inside the connector. `@mixto/source-kit/http` gathers
the essentials of the client the API and online spreadsheet connectors already had (ADR 0095, "Common
HTTP client"): asking through `network.fetch` without following redirects, waiting when the source asks
(up to three times, ten seconds each), reading the body with a cap (whole or in chunks, never delivering
a truncated one), rejecting compressed bodies and mapping each status to its error class. This connector
uses it; the other two keep theirs (see "For the tasks that follow").

### 11. The test data

All test data is invented, except the published signature examples (point 6), copied as data with their
source cited: their keys are the published example ones, which unlock nothing, and the point of the test
is to produce the same results. That is why the signature test names the provider, and the connector
declares it among its platforms.

## Changes from the review

A review of its own (Fable 5.2, high effort, 22-Nov-2026), in a PR on the task's branch. Four serious
findings, each fixed with a test that fails without the fix. Destinations, secrets and each place's
limits withstood the probes: none opens any access (details, with the mutant table, are in the review
PR).

Phase-level or maintenance-level ("The exit of a phase", the internal log): on a plain reading of that
rule all four are maintenance-level, because Mixto Lab loses or damages no data it held and no access is
opened. Two border on phase-level and the orchestrator decides: 1 accepts as a table a file that was
already damaged, and 2 violates F1's "Limits" criterion (a size that is neither cut nor reported: it
crashes the process).

1. **The sheet was never checked against its index.** Reading stopped on seeing the end of the cells
   (`</sheetData>`), and a part's size and CRC-32 are only checked when it finishes. Every spreadsheet
   sheet has content after its cells, so the check never ran for the sheet, which is the part that
   matters: an uncompressed sheet with one altered digit yielded a table with that digit. Now the part
   is read to the end (what follows the cells is not fed to the XML reader) and a damaged sheet fails
   before its last batch. A read that stops earlier (a few-row preview) never reaches that check: the
   CRC-32 of unread data cannot be known.
2. **A workbook of a few kilobytes could exceed the workbook reader's memory caps.** Three ways, all
   closed in `xmlReader` and `sheetRows`:
   - _The segment cap counted by `<`._ Inside a comment, CDATA section or processing instruction a `<`
     delimits nothing, and the reader accumulates them whole: one twice the cap passed without
     rejection, and so did longer ones. Now it counts what has been written since the reader last
     emitted an element or text, checked before writing each 64 KiB chunk: it never holds more than the
     cap. Also listening for the end of comments and instructions to reset the count was tried: it made
     the reader 2.3 times slower (862 ms vs 2000 ms per pass over a 200,000-row sheet) and is
     unnecessary, so they are not listened to.
   - _Open elements had no cap._ The reader keeps each open element until it closes. A sheet of three
     million unclosed `<a>`, 11 KB compressed, used 1.1 GB, measured (about 350 bytes per element). At
     that rate (a calculation, not a run), a 100 MiB sheet would need about 12 GB: the process runs out
     of memory. Now there is a depth cap (`MAX_XML_DEPTH`, 100 levels; a spreadsheet uses about ten) and
     one on the combined names and attributes of open elements (same as the segment cap).
   - _Batches were only checked once per decompressor push_, which can deliver megabytes, and a row
     weighed only its values. A 43 KB workbook with rows holding one value in column one thousand
     accumulated 40,000 rows of a thousand slots in one batch (1.6 GB measured). Now the XML is fed to
     the reader in chunks, checking for a full batch between them, as the CSV reader does, and empty
     slots also count toward a row's weight, as in a CSV line.

   Feeding the XML in chunks calls for care not needed before: a cut can fall anywhere, splitting the
   two halves of a character outside the basic plane, or a carriage return from its line feed. Before,
   the reader received what the decoder emitted, which never splits them. The XML reader carries the
   first half over to the next write, and a test pins this down: it checks that the cut really falls
   between the halves, and goes red if the cut loses a position.
3. **Rules and caps with no test guarding them.** Each rule was broken on purpose: 85 mutants in one
   run, plus four on the remote read path, against the app test that the same bytes give the same table.
   Twelve non-equivalent ones survived: that write access stays `unknown` if the provider does not
   report a complete list or the account sees more files than the cap (point 8 asserts it, and it
   touches the "Read only" criterion); the check of the folder identifier and that it is a folder; that,
   when a file grows between two downloads, the new block is not delivered (point 3 asserts it); that an
   address carries no user or password (point 5); and, in the workbook reader, the row cap, the
   shared-strings total cap, the cell-format cap, a nonexistent cell reference and a string the workbook
   does not have. The twelfth is in the task's central test: its data was all ASCII, where both
   encodings give the same result, so reading the remote file with another encoding did not turn it red.
   Through the app the two paths already gave the same table and the same error for a file with accented
   characters; only the test was missing. Each now has its own, and its mutant goes red.

   The address-with-user one had been deemed equivalent, because the network gate rejects such an
   address anyway. Running the mutant showed that holds for the link and for the cloud folder's API and
   token addresses, but not for the store: its adapter builds the address from the origin, which no
   longer carries the user, so the gate saw nothing to reject and a signed request went out. The
   password written in the address did not travel. For that field, the connector's check is the only
   one.
4. **A test depended on how long the machine takes** (ADR 0042). The "it yields the turn" one canceled
   at 50 ms and required the read to fail within 2 s. Now the cancellation is scheduled for the first
   time the read yields: if it never yielded, it would complete and the test would fail. It does not
   look at the clock.

What the review accepted unchanged: the mutants that survive because they are equivalent, each with its
reason in the PR's table, which also says whether the reason was run or only read in the code. They are
second checks guarding the same thing as another (the address inside the link's folder, which
`nameParts` already guarantees; resolving the destinations on opening, which the gate repeats on each
request; the length of a value, which is looked at on gathering it and on closing the cell: with the
four checks removed at once, two tests go red) or cutoffs that merely bring forward one that would
happen anyway (the declared size over the cap, before reading). The list of minor findings goes to this
review's maintenance issue.

## Consequences

- A link connection keeps one secret per link. Ten files at ten links mean ten connections; ten files in
  a shared folder mean one.
- A remote text file is downloaded twice per load when any type has to be inferred; once if all types
  are chosen.
- `connector-files` gets smaller: its read options, its reader and its test CSV builder live in
  `source-kit` (`connector-files/testing` re-exports it, with the test workbook builder).
- A workbook is held entirely in memory while read, up to 100 MiB compressed; a remote one is downloaded
  once per load, even if types have to be inferred.
- The files connector's stored options move to version 2.
- One cloud folder connection per folder: the account may see more, but the connection reads only that
  one.

## For the tasks that follow

- **Moving the API and spreadsheet connectors to `@mixto/source-kit/http`.** Today each has its own
  client; the common one is already tested here. Migrating one means removing its `http.ts` and running
  its tests.
- **Another provider** is an adapter (`FileProvider`) in `providers/`, registered in
  `providers/index.ts`, with its option in the `provider` field and its fields with `visibleWhen`.
- **A link that does not say the format** (without an extension, like `/descargar?id=…`) requires
  choosing it on the resource. Deciding it from the response's `content-type` remains to be done, if
  someone asks.
- **Temporary credentials of the store** (`x-amz-security-token`): signing already supports them,
  tested, but the connection lacks the field. It will be added when someone needs it.
- **Other workbooks**: `.xlsm` is the same format with macros (which would not run) and could be added
  to the list; `.xls` (the old binary format) and `.ods` require another reader. Nor can the table's
  starting row be chosen: today the first row with values is the header, if requested.
- **A spreadsheet native to the service** (a document, not a file) is read by the online spreadsheet
  connector, not this one. The rejection asks to export it as CSV or xlsx into the folder; it could name
  that other connector.
