# 0108. Remote file: a link, a cloud folder or an object store, read like an uploaded file

Date: 2026-11-22. Status: accepted, reviewed. Task 22 of F1 (N4). It touches sensitive
routes (`packages/connector-*/src/` and `packages/source-kit/src/`: it opens connections, stores
credentials and signs requests) and went through its own review: four serious findings, all
fixed, three of them in the workbook reader (see "Changes from the review"). What is marked as a
proposal was not asked for.

What was asked: a file that lives outside (at a link, in a cloud folder or in an object
store) is queried with SQL and gives the same table as the same file uploaded. CSV and Excel go through
the same reading as an uploaded file, not a copy. Read only and only on what the person
chose, with the smallest permission. An internal destination is rejected with the validation of task 4,
also after a redirect, and metadata addresses always. The credentials are
stored as secrets (task 3) and never come out.

**Note (24-Nov-2026).** "Internal destination" is read with the installation's rule (team decision
on the review of boundary F1-4, which another change carries out). The installation's own services (ADR 0121) and metadata addresses are always
rejected. The rest of the private network follows
`CONNECTOR_PRIVATE_NETWORKS`, which comes open from the factory. With that, a link or a store without
a credential reads as a table whatever an internal service without a key serves, and whoever installs closes it with
`deny` or with a list of ranges. The test with the factory rule and the installation guide go in
another change.

## Decision

### 1. A new connector, not the files one

`packages/connector-remote-file` (id `remote-file`, family `tabular`). The files connector reads
what a person **uploads** (`resource.upload`); this one reads what **the options of a
resource name**, without a catalog (`readsByOptions`, ADR 0091). They are two different paths of the app: joining them
into one connector forced the files one to go out to the network and declare credentials it does not use.
With two, the resources screen, the load, the query and the refresh of task 28 work without
touching the app.

A connection is **one place** at a provider: a link (to a file or to a folder), a
bucket and a folder of an object store, or a cloud folder shared with a
service account. What is each provider's own lives in an adapter
(`FileProvider`, `provider.ts`), as in the spreadsheet connector (ADR 0095): how it identifies itself, which
servers it calls, how it finds the file and what each error says. The rest of the connector knows
of no provider. The name of each provider only appears inside the connector's folder, which
declares its platforms in `package.json`.

### 2. The same reading, not a copy

The reading of a text file (`csv.ts`, `reader.ts` and the read options) moved from
`connector-files` to `@mixto/source-kit` (`csv`, `file-reader`, `file-options`). Both connectors
call it the same: the files one with what was uploaded; this one, with the remote file seen as the content
of an upload (`UploadedContent`, `content.ts`), which is downloaded while it is read. There is no copy of the
reader or of the file.

An Excel workbook too: `readFile` receives what the file is (`kind`: text or workbook) and, if it is a
workbook, takes its rows from the workbook reader (point 9) instead of the CSV one. From there, type
inference, the conversion of each value, the caps and the batches are the same (`readRows`). What it is is
said by the name's extension (`fileKindOf`), or the format the resource chooses.

The check that a file is text (that of uploads, ADR 0100: `looksLikeText` over the
first 8 KiB, with the encodings the reading declares) is also the same: `textChecked`
(`@mixto/source-kit/file-reader`) applies it to the beginning of the content before delivering a byte.
A workbook does not go through it (it is not text): its reader checks it, which rejects what is not a workbook.

The proof that it is the same reading is in the app: the same bytes, uploaded by the files
connector and read by this one, give the same table queried with SQL, with the same column types;
for a CSV and for a workbook, by link, by store and by cloud folder. The same bytes that are not text are rejected
by both paths. A walk uploads a two-sheet workbook through the files screen and loads the
second. The image case (proposal: the plan asked only for the case) loads a CSV and a workbook with
the same rows inside the real image, so it is seen that the reader's dependencies travel in it.

### 3. The two downloads of one read have to give the same

The text reading goes over the file twice when it has to infer types: once to
look at them, again to deliver the rows. A remote file is downloaded twice, and between one and the other
it can change. If it were not checked, the table would be left with the types of one version and the rows of another.

`remoteContent` carries the fingerprint (SHA-256) of each 256 KiB block. The first download that closes
a block sets its fingerprint, and where the file ends if it gets to the end. A download that goes past a
block that already has a fingerprint holds it until it has it whole, compares it and only then delivers it;
if it does not match, if it brings more or ends earlier, it fails with `unavailable` ("The file changed while it was
being read") without delivering that block. So what the reading receives is always that of the first
download, also when the second is cut before the end because it already has the rows asked for.

Whoever loads receives the error and the previous table stays whole: the load changes the table only if it
ends (ADR 0091, ADR 0069). The app tests it with a file of several blocks that changes in a
later block, looking at the table with SQL after the failure.

What is assumed: that a file that did not change delivers the same bytes in two downloads. If a
server delivers different bytes for the same file (for example, a CSV built on each
request), the load always fails with that message; nothing is ever lost or mixed.

### 4. The link is a secret, and the connection chooses the folder

A shared link is a credential: whoever has it reads the file. A resource's options
are stored in clear and shown (`resource-load`, `listResourceTables`), so the link cannot
be an option: it is a secret field of the connection (`link`, encrypted like every secret,
task 3). One connection per link.

- **Link to a file**: the resource names none.
- **Link to a folder**: a link that ends in `/` and brings no parameters. The resource names the
  file inside it (`ventas.csv`, `2031/ventas.csv`).

The name a resource writes is checked without touching the network (`paths.ts`): parts separated by `/`,
none empty, none `.` or `..`, without `\` or control characters, without a leading `/` and at
most 1024 bytes. Each part is encoded whole (`encodePart`, which also encodes `! ' ( ) *`), and
the resulting address has to stay inside the link's folder, on the same server.

**With a link to a folder, the test file is the only signal that the link works.** The
folder is not listed (a server that shares by link has no reason to allow it), so
identifying reads the first byte of the connection's test file, and each
read does that too on opening. If that file is no longer there, each read fails as `authentication`, with a
message that says the link may be wrong, expired or no longer shared, or that the test
file is no longer in the folder. Without a test file, identifying only checks that the server
responds. It is a decision the plan did not fix; if it fails, what happens is that nothing is read, never that
something else is read or a table is lost.

No error, log or result repeats the link's path or parameters, which is where the
secret goes. Of it, at most, the file name and the server are named: the network gate says which
server it rejected when it does not let a destination be reached.

### 5. A redirect is followed through the gate, hop by hop

The network gate (ADR 0025) follows redirects on its own, checking each destination. This
connector nonetheless asks for them unfollowed (`redirect: "manual"`) and follows each hop itself, with a
new request through the gate, for two reasons: to check that each hop uses `https` (or `http` only if
the connection allows it) and carries no user or password, and to count the hops (at most five). A
hop to an internal network or to a metadata address is rejected by the gate like the first:
`configuration`, "That destination is not allowed". Metadata and link-local addresses
are always rejected, even if the installation allows its internal network.

A compressed response (`content-encoding` other than `identity`) is rejected: the gate does not
decompress it or ask for it, and reading it would be reading bytes that are not the file. A file larger than
`maxBytesRead` fails before being read if it announces it, or on exceeding it otherwise; it is never delivered cut.

### 6. The object store: its own signature, only `GET`, fixed bucket and folder

An object store with the S3 interface (that of several stores besides the one that gave it the name).
The connection keeps the service's address (no default value: the person types it), the
region, the bucket, the folder and the access key with its secret, both as secrets.

- **The signature is our own code** (`sigv4.ts`, version 4 of the signature, with `node:crypto`), not the
  provider's SDK: the SDK opens its own connections and would skip the network gate. It is security
  code, so `sigv4.test.ts` tests it against **the published examples** (those of the
  store's documentation and the public test set of the signature), not only against the simulated
  source. The simulated source, besides, checks the signature with a separate implementation, built
  from what arrives over the network: so it is seen that what was signed is what was sent.
- **Only `GET`**, and never a listing: identifying asks for the first byte of a fixed name of the
  folder (`.mixto-connection-check`, `Range: bytes=0-0`), and whether it does not exist or cannot be read it says
  just the same that the key works. The connection's test file is read the same, one byte.
- **The connection fixes the bucket and the folder.** The name a resource asks for is checked
  (point 4) and always searched inside the folder; a folder with `..`, empty parts or
  control characters is not accepted.
- **The minimum permission is `s3:GetObject` on `contenedor/carpeta/*`.** With it alone, a file that
  does not exist responds "access denied" (the store does not say whether it exists to whoever cannot list), and the
  error explains it. With `s3:ListBucket` restricted to that folder, besides, a missing file is
  reported as such. The smallest policy:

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

- **A redirect from the store is not followed**: the signature is for one server.
- **Of an error response only its code is looked at** (`<Code>`), against a fixed list; the rest
  (the message, the requested key) does not appear in any error.

### 7. The write warning says `unknown` with a link and with a store

Neither a link nor the S3 interface has a read-only question to know whether the credential
can write: one would have to try. A link may be one of those that allow editing on the provider's
site, and a key may have more permissions than are used. The connection test skips
`write_check` and says `writeAccess: "unknown"`, and the interface warns as with every `unknown`. The
connector, in any case, never sends a request that writes.

### 8. The cloud folder: `drive.readonly` and its two limits

Team decision (22-Nov-2026): a Google Drive folder, read with a service account and the
permission `drive.readonly`, with two limits. The adapter is `providers/drive.ts`.

- **The account sees only what is shared with it.** A service account sees nobody's files:
  the person shares the folder with it. The help of the key field tells them to share only that
  folder, as a reader. A folder not shared with it responds that it does not exist, and the error says
  so: `permission`, "The folder is not shared with the account".
- **The connection fixes the folder and reads only what is directly in it.** The connection keeps
  the folder's identifier. The name a resource asks for has a single part (without `/`): there are
  no subfolders. It is searched among the files whose parent is that folder (`'carpeta' in parents and
  name = '…' and trashed = false`), so a file with the same name in another folder the account
  also sees is not found. A subfolder, a shortcut (it leads anywhere) and a
  document native to the service (it is not a downloadable file) are rejected with their message; two
  files with the same name in the folder, too, instead of choosing one.
- **The search goes through all its pages.** The provider can deliver short or empty pages
  before the end, so the first is not enough: `nextPageToken` is followed (up to 50 pages) and it
  stops at the second file with that name. Only a search the provider declares
  complete (`incompleteSearch: false`) is trusted; otherwise, the read fails as `unavailable` instead of saying
  the file is missing or taking one of two repeated ones.
- **How it identifies itself**: the account's key signs a request (JWT, RS256) that the provider exchanges
  for a short-lived access token, with the same credential as the spreadsheet connector and the
  warehouse one (`@mixto/source-kit/service-account`). With `drive.readonly` the provider rejects every
  write even if the account is an editor.
- **The write warning can be known here**: with the same read token, the connection test
  looks at whether the account can edit the folder and, if not, each file it sees, up to 1000
  (`MAX_WRITE_CHECK_FILES`, like the spreadsheet connector). If it can edit any, `detected`; if
  the provider does not say the list is complete, or the account sees more files than the cap, the step
  fails and the warning stays `unknown`.
- **The API and token addresses** are advanced fields, with the public one by default, as
  in the spreadsheet and warehouse connectors (proposal: the plan did not ask for them; they are the way of the
  simulated source and of one's own proxy). They go through the network gate like any other: a metadata
  one is always rejected, and one of the internal network if the installation does not allow it. Neither the
  token exchange, nor the API, nor the download follows a redirect: the signed request goes only to the
  token address, and the token only to the API's. Changing either of the two in a saved
  connection asks to type the key again (the app's rule for all readable data,
  `mergeConfig` in `apps/web/src/server/connections.ts`): a saved key is not used against another
  destination.

The simulated source (`testing/simulated-drive.ts`) checks the signature of each request, delivers tokens
with the permission asked for and responds to each account only with what was shared with it, with invented accounts,
folders and files. The tests (`drive.test.ts`) show the two limits against it:
an unshared folder, a file of another folder with the same name, one of a subfolder,
a shortcut and a document native to the service are not read, and none is downloaded; a name with
folders does not even reach the provider. Also that the permission asked for is always `drive.readonly`, that
no method other than `GET` ever goes out (except the `POST` of the token exchange), and that neither the key,
nor a request's signature, nor a token appears in an error, a report, a result or the log,
not even when a token expires and another is asked for. And the destinations: a metadata address or one of the
internal network does not get past `resolve`, a redirect of the token exchange, of the API or of the content is not
followed (a destination that counts what reaches it receives nothing), and a list in short or
empty pages, or one the provider does not declare complete, does not make a file that is there look missing.
Conformance also runs against it.

### 9. Excel: our own reader in `source-kit`

Team decision (22-Nov-2026, option A): the workbook reader (`.xlsx`) is our own, in
`@mixto/source-kit/workbook`, on two small dependencies: `fflate@0.8.3` (decompress) and
`saxes@6.0.0` (read XML as a stream), with `xmlchars@2.2.0`, which `saxes` brings. **It is an approved
deviation from the plan**, which asked for "a known library" to read Excel. Why, from what was looked at
on 22-Nov-2026:

- `read-excel-file@9.3.14`, the only one that met the plan and passed `pnpm check:supply`, reads the whole
  workbook into memory without a cap on what it decompresses: a small malicious file expands to
  gigabytes, and to avoid it one would have to check the zip from outside before passing it in. Besides, it releases
  versions almost daily.
- `exceljs@4.4.0` does not pass `pnpm check:supply` (undeclared licenses in its dependencies and a security
  advisory; they are 193 packages), and `xlsx@0.18.5` has an unfixed high advisory in the registry.
- With our own reader, the caps (on what is decompressed, on shared strings and on
  columns) stay in our hands, and they are three packages in all, without temporary files.

The zip and the XML do go with known libraries; what is our own is what belongs to the format: which parts are
read and how each cell is written. The risk is that code of ours; so as not to test it only against
workbooks built by the tests, one of them reads a workbook made with LibreOffice with invented
data (`testing/fixtures/libro-de-ventas.xlsx`, with its `.fods` source next to it).

- **The zip** (`zip.ts`) is read from its index, at the end of the file, that is why the whole workbook is
  in memory, with a cap (`MAX_WORKBOOK_BYTES`, 100 MiB). zip64, multiple disks, encryption,
  methods other than store or deflate, repeated names and parts that go outside the file are rejected. What
  is decompressed is not kept: it is decompressed 4 KiB of compressed data at a time (which give, at
  most, about 4 MiB) and counted against what the part declares and against its cap; at the end its
  CRC-32 is checked, also that of the sheet, which is gone through to the end even if its cells end earlier
  (review). A workbook that says it weighs little and decompresses a lot fails on exceeding it, never afterwards.
- **The XML** is gone through as a stream, twice (infer and deliver), like a CSV. A
  `DOCTYPE` is rejected (no entities, no expansion). Everything the XML reader keeps has a cap
  (review): what it gathers before delivering it, counted from its last delivery and not by the `<`;
  how deep the elements nest (100 levels); and what the names and attributes of the
  elements open at once add up to.
- **The caps**: decompressed, 1 GiB per sheet, 16 MiB per part that describes the workbook and 256 MiB of
  shared strings; 1,000,000 shared strings and 32 Mi characters among all; 100,000
  cell formats; and those of each row and value, the same as in a CSV (1000 columns, 1,000,000
  characters per value, 8 MiB per row).
- **Each cell** gives the text the sheet saved as CSV would give: a text as it is, a number with
  a point (the decimal separator of the options does not apply to a workbook), `true` or `false`, a formula
  error as its text. A formula has the value the spreadsheet saved as its result: nothing is
  computed. A number with a date or time format is written as a date, date and time or time, **without a
  zone** (the spreadsheet does not keep it), counting from 1900 or 1904 depending on the workbook, with the 29 February
  1900 that did not exist. A row without any value is not a row, like a blank line.
- **Which sheet**: the one the `sheet` option names, or the first visible one.
- **It yields the turn** every 512 KiB of XML: it is all memory work, and without that a large sheet would not
  let anything else run, not even cancellation.

The files connector adds `.xlsx` to what it accepts and the `sheet` field to its options: its saved
options version goes to 2, with the conversion from 1 (it adds an optional field) and its test.
It declares it binary (it is not among its text uploads), so the platform does not check it as text.
`pnpm-lock.yaml` was changed only for those three dependencies and the entry of the new connector;
`pnpm check:supply` and `pnpm sbom` pass.

### 10. A common HTTP client in `source-kit` (proposal)

It was not asked for: the client could live inside the connector. `@mixto/source-kit/http` gathers the essentials of the client the API connector and the online
spreadsheet one already had (ADR 0095, "Common HTTP client"): asking through `network.fetch` without following
redirects, waiting when the source asks (up to three times, ten seconds each), reading the
body with a cap (whole or in chunks, never delivering a cut one), rejecting a compressed one and
mapping each status to its error class. This connector uses it; the other two keep theirs
(see "For the tasks that follow").

### 11. The test data

All test data is invented, except the published examples of the signature (point 6), which are
copied as data citing where they come from: their keys are the example ones they publish, they are good
for nothing, and the point of the test is precisely to give the same result as them. That is why the
signature test names the provider, and the connector declares it among its platforms.

## Changes from the review

A review of its own (Fable 5.2, high effort, 22-Nov-2026), in a PR on the task's branch. Four
serious findings, each fixed with a test that fails without the fix. The destinations, the
secrets and the limits of each place withstood the probes: none opens an access (the detail,
with the mutants table, is in the review PR).

Whether they are of the phase or of maintenance ("The exit of a phase", the internal log): by the
plain reading of that rule all four are of maintenance, because Mixto Lab loses or damages no data it
had and no access is opened. Two graze the phase and the orchestrator decides: 1 lets through as
a table a file that already came damaged, and 2 goes against F1's "Limits" criterion (a size that
neither cuts nor is reported: it brings down the process).

1. **The sheet was never checked against its index.** The reading cut on seeing the end of the
   cells (`</sheetData>`), and a part's size and CRC-32 are only looked at on finishing it. Every
   sheet of a spreadsheet brings something after its cells, so the check never ran for
   the sheet, which is the part that matters: a sheet stored uncompressed with a changed digit
   gave a table, with the changed digit. Now the part is gone through to the end (what follows
   the cells is not given to the XML reader) and a damaged sheet fails before its last batch.
   Whoever cuts the reading earlier (a preview of a few rows) does not get to that check: one cannot
   know the CRC-32 of what was not read.
2. **The workbook reader's memory caps could be exceeded with a workbook of a few kilobytes.**
   Three ways, all three closed in `xmlReader` and `sheetRows`:
   - _The cap of a stretch counted by the `<`._ Inside a comment, a CDATA section or
     an instruction a `<` cuts nothing, and the reader gathers them whole: one twice the cap
     passed without rejection, and the same a longer one. Now what was written since the last time the reader delivered an
     element or a text is counted, and it is looked at before writing each 64 KiB piece to it: it never comes to hold
     more than the cap. Listening also for the end of comments and instructions to
     restart the count was tried: it made the reader 2.3 times slower (862 ms against 2000 ms per pass over
     a 200,000-row sheet) and it is not needed, so they are not listened to.
   - _Open elements had no cap._ The reader keeps each open element until it is
     closed. A sheet of three million unclosed `<a>`, 11 KB compressed, took up 1.1 GB measured
     (about 350 bytes per element). At that rate, and this is a calculation and not a run, a sheet of
     100 MiB would ask for about 12 GB: the process runs out of memory. Now there is a depth cap
     (`MAX_XML_DEPTH`, 100 levels; a spreadsheet uses about ten) and one on what the names and
     attributes of the open elements add up to (the same as that of a stretch).
   - _A batch of rows was looked at once per push of the decompressor_, which can deliver
     megabytes, and a row weighed only by its values. A 43 KB workbook with rows of one value in
     column one thousand gathered 40,000 rows of a thousand places in one batch (1.6 GB measured). Now the XML is
     given to the reader in pieces and between one and the other it is looked at whether there is a batch, as the CSV reader
     does, and a row also weighs by its empty places, like a CSV line.

   Giving the XML to the reader in pieces brings a care that was not needed before: the cut falls
   anywhere, and it can split the two halves of a character outside the basic plane, or a
   carriage return from its line break. Before, the reader received what the
   decoder delivered, which does not split them. The XML reader keeps the first half for the next
   write, and a test fixes it: it checks that the cut really falls between the two halves, and goes
   red if the cut loses a place.
3. **Rules and caps without a test looking after them.** Each rule was broken on purpose: 85
   mutants in a single run, and four more on the reading of the remote path, against the app test
   that the same bytes give the same table. Twelve survived that were not
   equivalent: that the write warning stays `unknown` if the provider does not give the list
   as complete or if the account sees more files than the cap (point 8 asserts it, and it touches the
   "Read only" criterion); the check of the folder identifier and that it is a folder;
   that of a file that grew between two downloads the new block is not delivered (point 3
   asserts it); that an address carries no user or password (point 5); and, in the workbook
   reader, the cap of a row, that of what the shared strings add up to, that of cell
   formats, a cell reference that does not exist and a text the workbook does not have. The twelfth is
   of the task's central test: its data was all ASCII, where the two encodings give
   the same, so reading the remote file with another encoding did not turn it red. Through the app the
   two paths already gave the same table and the same error with a file with accents; the
   test was missing. Each one now has its own, and its mutant goes red.

   The one of the address with a user had been taken as equivalent, because the network gate
   rejects such an address anyway. Run with the mutant, that holds for the link and for the API
   and the token of the cloud folder, but not for the store: its adapter builds the address
   from the origin, which no longer carries the user, so the gate sees nothing to reject and a
   signed request went out. The key written in the address did not travel. For that field, the
   connector's check is the only one there is.
4. **A test depended on how long the machine takes** (ADR 0042). That of "it yields the turn" canceled
   at 50 ms and asked the read to fail before 2 s. Now the cancellation is left for the
   first turn the read yields: if it yielded none, it would finish whole and the test
   would fail. It does not look at the clock.

What the review took as good without changing it: the mutants that survive for being equivalent,
each with its reason in the PR's table, which also says whether the reason was run or only read in
the code. They are second checks that look after the same as another (the address inside the link's folder,
which `nameParts` already guarantees; resolving the destinations on opening, which the gate repeats on
each request; the length of a value, which is looked at on gathering it and on closing the cell: with the
four checks removed at once, two tests go red) or cuts that only bring forward one that arrives anyway
(the announced size over the cap, before reading). The list of minor ones goes to the maintenance
issue of this review.

## Consequences

- A link connection keeps one secret per link. Ten files at ten links are ten
  connections; ten files in a shared folder are one.
- A remote text file is downloaded twice per load when some type has to be inferred; with
  all types chosen, once.
- `connector-files` is left smaller: its read options, its reader and its test CSV builder
  live in `source-kit` (`connector-files/testing` re-exports it, with the test workbook
  builder).
- A workbook is held whole in memory while it is read, up to 100 MiB compressed; a remote one is downloaded
  once per load, even if types have to be inferred.
- The files connector's saved options go in version 2.
- A cloud folder connection per folder: the account can see more, but the connection reads
  only that one.

## For the tasks that follow

- **Moving the API and spreadsheet connectors to `@mixto/source-kit/http`.** Today each has its
  client; the common one is already tested here. Changing one is removing its `http.ts` and running its tests.
- **Another provider** is an adapter (`FileProvider`) in `providers/`, noted in
  `providers/index.ts`, with its option in the `provider` field and its fields with `visibleWhen`.
- **A link that does not say the format** (without an extension, like `/descargar?id=…`) asks to choose it in the
  resource. Looking at the response's `content-type` to decide it remains to be done, if someone
  asks.
- **Temporary credentials of the store** (`x-amz-security-token`): the signature already supports them and it is
  tested, but the connection does not have the field. It is added when someone needs it.
- **Other workbooks**: `.xlsm` is the same format with macros (which would not run) and could be added
  to the list; `.xls` (the old, binary format) and `.ods` ask for another reader. Nor is it chosen from
  which row the table starts: today the first row with values is the header, if asked.
- **A spreadsheet native to the service** (a document, not a file) is read by the online spreadsheets
  connector, not this one. The rejection asks to export it as CSV or xlsx to the folder; it could
  name that other connector.
