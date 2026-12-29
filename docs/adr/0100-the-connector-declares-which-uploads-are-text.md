# 0100. The connector declares which uploads are text

Date: 2026-11-22. Status: accepted, reviewed (see "Changes from the review", at the end). Other pending
(N4, contract the team approves, approved on 2026-11-22 with the recommended choices), with the
team's decision of 22-Nov-2026: **the connector declares it**. It changes the connector contract
([ADR 0022](0022-connector-contract.md), second round in
[ADR 0066](0066-second-round-of-the-connector-contract.md)) and the text check of an upload
([ADR 0079](0079-when-an-upload-completes-its-start-is-text.md)). It touches sensitive routes:
`packages/connectors/src/` and the `src/manifest.ts` of each connector. It goes before task 22, which
adds Excel. What is marked as a proposal was not asked for.

## What was happening

Since ADR 0079, on completing an upload the platform checks that the first 8 KiB are
text, and rejects it with `not_text` if not. It ran for every connection whose connector declares
`resource.upload`, as if everything uploaded were text. The contract did not say that: `upload`
declared only the extensions. And the encodings it was checked with came from the resource's field
called `encoding`, which is the name the files connector uses; without that field,
only `utf-8`. With the first extension that is not text (an `.xlsx`, which is a zip and starts with
`PK\x03\x04`), every file of that extension would have been rejected with `not_text`.

## Decision

### 1. The contract: `resource.upload.text`

`resource.upload` has two parts, both mandatory:

```ts
upload: {
  extensions: ["csv", "xlsx"],
  text: [{ extension: "csv", encodings: ["utf-8", "windows-1252"] }],
},
```

- `extensions` stays as it was: the accepted ones, without a dot, in lowercase, without repeating.
- `text` says which of those are text and in which encodings each can come. **An accepted one
  that is not in `text` is not text.** There is no default value: if none is text, `text: []`.
  It is the same rule ADR 0066 used with the new data of the dialect: a default value
  would be a guess about the connector's files.
- It is a list of entries, one per extension, and not an object with the extension as key. In an
  object, a repeated extension disappears before reaching the check (and `checkConnector`
  also receives connectors that did not go through the compiler), and an extension named like
  something every object has (`constructor`) would read what it is not.

### 2. The encodings the platform knows

`TEXT_ENCODINGS` (in `packages/connectors/src/uploads.ts`): the 39 of the web's encoding
standard (WHATWG Encoding), with their names, minus `replacement`, which reads nothing. It is what the
platform's text decoder (`TextDecoder`) reads, and there is a test that checks that the
installation's builds each one and calls it by that same name. A connector declares its
encodings with those names. Another name for the same encoding is rejected, and the error says
which to write (`"latin1" is another name for "windows-1252": write "windows-1252"`).

### 3. What `defineConnector` and `checkConnector` reject

Both go through `parseManifest`, so the check exists only once, in `manifest.ts`. Each
problem comes out with its place and a text that says what is missing or wrong:

| Declaration                                           | Place                                | Problem                                                                             |
| ----------------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------- |
| `text` is missing                                     | `resource.upload.text`               | `missing: which extensions are text, and in which encodings ([] if none is)`        |
| A text extension without an encoding                  | `resource.upload.text.N.encodings`   | `a text extension needs at least one encoding (see TEXT_ENCODINGS)`                 |
| An entry without `encodings`                          | `resource.upload.text.N.encodings`   | `missing: the encodings this text extension can come in (see TEXT_ENCODINGS)`       |
| An encoding the platform does not know                | `resource.upload.text.N.encodings.M` | `"x" is not an encoding the platform knows (see TEXT_ENCODINGS)`, or which to write |
| A repeated encoding                                   | `resource.upload.text.N.encodings`   | `repeats an encoding`                                                               |
| A text extension that is not among the accepted       | `resource.upload.text.N.extension`   | `"tsv" is not one of resource.upload.extensions`                                    |
| An extension declared text twice                      | `resource.upload.text.N.extension`   | `"csv" is declared as text more than once`                                          |
| A repeated extension among the accepted (already was) | `resource.upload.extensions`         | `repeats an extension`                                                              |

### 4. The contract version goes to 3

`text` is mandatory: a connector written for 2 that declares `upload` does not bring it. The number
exists to say that, as in ADR 0066. `CONNECTOR_CONTRACT_VERSION` goes to 3, and a connector
written for 2 is rejected on registering it. The five connectors of the repo, the template and the fake
ones change the number; those that declare uploads (the files one and `memory-rows`) add their
`text`.

### 5. The check on completing an upload

`completeUpload` (`apps/web/src/server/files.ts`) no longer reads any field of the resource. With the
extension of the saved name and the declaration of the installed connector (`uploadKindOf`):

- **Declared text:** it is checked as until today (ADR 0079), with the declared encodings.
- **Accepted and not text:** it is not checked whether it is text. The fingerprint is computed and it is saved; what it
  brings is the connector's responsibility, which reads it in the preview and in the load, and fails with
  `configuration` if it cannot.
- **No longer accepted** (proposal): the upload may have started with another version of the connector, because it
  lives up to 24 hours and the manifest is read on completing. If the installed version no longer accepts its
  extension, nobody will be able to read it: it is removed like one that is not text, with
  `unsupported_extension` (the reason and the language key `startUpload` already had). It does not fall into
  "not text, passes", which would save without checking what nobody reads.

The extension of a name comes from a single function (`uploadExtensionOf`: what follows the last
dot, in lowercase), the same as `startUpload`'s, so that both look at the same extension.
`rejectNotText` became `rejectUpload`, with the reason as data: the deletion path is the same.

### 6. The rule of what is text moves to the contract (proposal)

`looksLikeText`, `TEXT_SNIFF_BYTES` and `HeadCollector` lived in `apps/web/src/server/files-text.ts`.
They move, unchanged, to `packages/connectors/src/uploads.ts`, with their tests
(`uploads.test.ts`). So the platform and the conformance suite (point 7) use it the same, without a
copy, and whoever writes a connector can read exactly what the platform checks. The cost: "what
is text" stays as part of the contract, and changing it later is a contract change.

### 7. The conformance suite

The `manifest` check, which runs for every connector, looks besides that what the test source
uploads matches the declaration:

- it only uploads if the connector declares `resource.upload`;
- each file has an accepted extension;
- the beginning of each file of a text extension is text in some of its encodings,
  with the platform's rule. Otherwise, the platform would reject the file the
  connector is tested with before the connector sees it.

And the other way around (the review added it, as a proposal): **a connector that declares `resource.upload` tests
it**. One of the two tables the suite reads from a `tabular` or `api` connector (`types` and
`long`) has to arrive as an uploaded file. Otherwise, the suite would read no upload and what
was declared would pass without anyone looking at it. The slow read does not count, because it is not read.

It looks at the reads of the suite's five tables and the slow read; of the slow one, only the name
(it takes long to deliver everything and `activeWork` counts it). The two the suite reads are always looked at,
whether they have a path or not; of the others, only one with odd names that the source could not create is skipped. From
each file it reads only the 8 KiB the platform looks at. It is an extension of `manifest` and not a
new check: a new one would be skipped in
every connector without uploads, would change the list of passed checks of the files connector (and
the task asks that no test of its change) and the count of 26 in the guide and the template.

### 8. What each connector declares

- **Files:** its three extensions are text, in `utf-8` and `windows-1252`, the ones its reader can
  read (`FILE_TEXT_UPLOADS`, taken from `ENCODINGS`). It is the same as was checked before, now
  declared: none of its tests changes.
- **`memory-rows`** (fake): `csv`, text in `utf-8`, which is the only thing it reads. Its harness uploads
  the `long` table as CSV (since the review): it reads from the catalog and also receives files.
- **The template** declares no uploads; its manifest brings a comment with the example.

## What changes for what is already saved

**Nothing saved changes schema, and there is no conversion.** The manifest is not saved in any
database (each connector builds it on loading), and neither is the contract version: no file of
`packages/db` or `packages/core/schemas` names it. Saved uploads (`file_upload`) do not
save what the connector declared: it is read on completing. An upload open at upgrade time follows
point 5.

## What it costs

- A number in each connector and a list in those that have uploads. The same for whoever writes one.
- **A broad encoding loosens the check.** With `utf-16le` or with one that reads almost any
  byte (`windows-1252`, `x-user-defined`) more files that are not text pass. The check is
  still a floor (ADR 0079): what passes is read by the connector with the chosen encoding.
- **What is not text is not checked by the platform.** A 200 MB binary with a non-text
  extension is saved whole until the preview or the load reject it, or until it expires (24
  hours). It is what the team asked for: it is the connector's responsibility.
- The suite looks that the test file is text in some declared encoding, not that the
  connector reads them all. The guide says so, in "Lo que la suite no comprueba".

## What is assumed, and what happens if it fails

- **The installation's decoder reads the 39 encodings.** A test checks it on the tests'
  Node (24, with full ICU). If an installation ran on one that does not read
  some, `looksLikeText` skips it (it does not bring down the check): a file that is only text in that
  encoding is rejected with `not_text`, visible to whoever uploads, without saving anything and without touching
  anything saved.
- **The manifest read on completing is that of the installed connector.** If it changed since the
  upload started, the current one rules (point 5): in the worst case the upload is removed and uploaded
  again. Nothing saved is lost: an upload not completed is not yet a table.

## What remains open

- Nothing of the contract. What another change left from the review (the text of `not_text`, which
  names "CSV, TSV or text"; reading the whole file before rejecting, and the rest) stays in that
  issue: it was not touched here.
- An already saved upload whose extension the installed connector stopped accepting can still be
  seen and loaded: that already happened before this change, and the extension is only looked at on completing. Now it is
  asymmetric with what happens on completing (point 5), and deciding what to do with it is another task. It
  loses or corrupts no data: what is saved stays as it was, and what is read from it is read by the
  connector, which checks what it brings.

## For the tasks that follow

- **Task 22 (remote file, with Excel).** It declares `xlsx` in `extensions` and not in `text`: the
  platform does not check it as text and saves it; the Excel reader checks what it brings and fails with
  `configuration` if it is not a workbook it can read. If the same connector reads CSV, it declares `csv` in
  `text` with the encodings its reader can read. Today the text check is only of what
  a person uploads (`completeUpload`): if the remote file goes another way, that way decides
  whether it uses it, with the same declaration (`uploadKindOf`).
- **A new connector with uploads.** `contract: 3`, and its `text`. The guide explains it in section 5.
- **Whoever changes what is text** (`looksLikeText`): it is in the contract, in `uploads.ts`. The
  platform and the suite use it, and changing it is a contract change.
- **Another change** (limits that are not finite numbers) touches `defineConnector`, `checkConnector` and the
  suite: here `connector.ts` was not touched except its tests (the number and one new test).

## How it is tested

- **The contract** (`packages/connectors`): `manifest.test.ts` (version 3, an upload of 2 that
  is rejected, and each senseless declaration with its place and message), `connector.test.ts` (that
  `defineConnector` and `checkConnector` reject it) and `uploads.test.ts` (the text rule, which came
  from the app; that the platform reads each encoding by that name; a name's extension;
  what a file is to its connector).
- **The suite** (`conformance.test.ts`, "lo que sube la fuente de prueba calza con lo declarado"):
  a broken version for each new failure (a non-accepted extension, a file that is not text in
  a text extension, another encoding, a connector without uploads that receives files, the slow
  read with another extension), the same non-text with a non-text extension, that the slow read's
  content is not read, that only 8 KiB of a long file are read and that a table the
  source could not create (the odd-names one) is not read. From the review: a connector that declares
  uploads and whose test source uploads neither of the two tables the suite reads does not pass, and what is
  uploaded for one of those two is looked at even if the source gives it no path. The five
  connectors of the repo, the template and the three fake ones pass it (`pnpm conformance:connectors`, 9 harnesses).
- **The app** (`apps/web/src/server/files-upload-text.test.ts`, with the database and the disk, and invented
  connectors): an `.xlsx` declared non-text is saved, of one and of two chunks, and the same bytes
  as `.csv` give `not_text`; with only UTF-8 declared, a windows-1252 CSV is rejected even if the
  `encoding` field offers it; without an `encoding` field and with windows-1252 declared, it passes; and an
  extension the installed connector no longer accepts is removed with `unsupported_extension`, while
  one already saved is returned as is.
- **They fail with the previous code** (measured, restoring the code and running the tests): with the
  whole previous code, the app's invented connector does not even register (the schema of 2 did not
  have `text`). With only the check of `files.ts` restored to the previous one (the encodings of the
  resource's `encoding` field, or `utf-8` if there is none, and checking everything uploaded), seven of
  the app's eight fail; that of the bytes of a zip named `.csv` passes, which was also rejected
  before. Without the extension of `manifest` in the suite, five of the eight of the new `describe`
  fail; the three where what is uploaded matches pass, which expect no failure.
- **The files connector stays the same:** its tests do not change, and those of `files.test.ts` about
  text pass without touching them.

## For the team

The new contract, plainly:

1. **A connector that receives files says, for each kind of file it accepts, whether it is text and in which
   encodings it can come.** What it accepts and does not say is text, is not text. There is nothing by
   default: if none is text, it says so with an empty list.
2. **The encodings are those of the web standard**, by name: 39, those the platform
   can read. A name that is not that is rejected, and the error says which to write.
3. **On registering the connector, what makes no sense is rejected**, with an error that says what is missing
   and where: a text type without an encoding, an unknown or repeated encoding, a repeated
   type or one not among the accepted, or the list missing.
4. **On completing an upload**, what the connector says is text is checked as today, with its
   encodings. What is not, passes without that check and the connector checks it on reading it. An `.xlsx`
   is no longer rejected as "not text".
5. **The conformance suite** checks, for every connector, that what its test uploads matches
   what it declares.
6. **The contract goes to version 3.** A connector written for 2 does not register. There is nothing
   saved to convert.

What the plan did not fix and I chose, each with its alternative:

- **A list by kind of file** (I recommend). The alternative, an object `{ csv: [...] }`, reads
  shorter, but a repeated type disappears without warning.
- **The 39 encodings of the standard** (I recommend). The alternative is a short list
  (`utf-8`, `utf-16le`, `utf-16be`, `windows-1252`): less to maintain, but the platform would choose
  for the connector, and adding one later is another change. Adding breaks nobody; removing does.
- **The rule of what is text moves to the contract** (proposal, I recommend), so that the suite uses the
  same as the platform. The alternative is leaving it in the app and having the suite not look at the content.
- **A file whose type the installed connector no longer accepts, on completing it, is removed** with "this
  type of file is not accepted" (proposal, I recommend). The alternative is letting it pass without checking.
- **The check goes inside `manifest`** and not as a new check, so that no
  test of the files connector changes.

## Changes from the review

A review of its own (2026-11-22), in another session and from scratch, with Fable 5.2
(`claude-fable-5-2`) and high effort. The done condition is met. One serious finding, **of
maintenance** (it is of the suite: it loses or corrupts no data and opens no access), fixed in the
review PR with two tests that fail without the fix. It changes none of the five choices
the team approved. The minor ones go to an issue.

**The serious one: the suite's check passed without looking at anything, by two paths.**

1. **A connector that declares uploads and whose harness uploads nothing.** `assertUploadsFit` looked only at what
   the harness uploaded (`checks.ts:297` before the review, `if (upload === undefined) continue`):
   if it uploaded nothing, `manifest` passed silently. It was the case of `memory-rows`, which declares
   `upload` and whose harness read everything from its catalog. Of the 9 harnesses of
   `pnpm conformance:connectors`, only the files connector's exercised the check. The
   guide already said that "an omission without a reason does not pass".
2. **What was uploaded for a table without a path was not looked at.** So as not to read a table with odd names that
   the source could not create, every table whose `path` gave `undefined` was skipped (`checks.ts:286`
   before the review). That also skipped what the connector does read. Measured with the files
   connector: with the harness without a path for `long` and that table uploaded as `long.json`, an extension
   the connector does not accept, the whole suite passed (12 passed, 0 failures).

_Fix_ (`packages/connectors/src/conformance/checks.ts`):

- The two tables the suite reads from a `tabular` or `api` connector (`types` and `long`,
  `READ_TABLE_KEYS`) are always looked at, whether they have a path or not. The skip for "no path" stays only for the
  two with odd names, which are the only ones the harness may not create.
- If the manifest declares `upload` and neither of those two arrives uploaded, `manifest` fails and says what
  to do. The slow read does not count: its content is not read.
- The memory harness uploads `long` as CSV when its connector declares uploads
  (`packages/connectors/src/testing/memory-harness.ts`). With that `memory-rows` passes the same
  checks as before, now with one read per uploaded file.

_Tests_ (`conformance.test.ts`): "un conector que declara subidas y cuya fuente de prueba no sube
nada no pasa" and "lo que se sube para una tabla que la suite lee se mira aunque no tenga ruta". Both
fail with the previous code. Removing each line of the fix, some test goes red.

**It is a new obligation of the harness, and it is the review's proposal.** Whoever declares `upload` uploads at
least one of the two tables the suite reads. It was not in what the team approved. Today it only changes the
fake connector; the files one already uploaded all five. The guide says it in step 4 and in
section 5.

**What the review measured and holds**

- **The four counts of the PR reproduce.** With the previous `manifest.ts` the 8 tests
  of the app fail; with the check of `files.ts` restored to the previous one, 7 of the 8; without the extension of
  `manifest`, 5 of the 8 of the new `describe`; and `pnpm conformance:connectors` gives 9 harnesses and 0 with
  failure.
- **Breaking each rule on purpose, it goes red.** 34 changes, one at a time: a name's
  extension (first dot instead of the last, without lowercase), the text rule (`fatal`, streaming
  reading, the controls, skipping an unknown encoding, the 8 KiB), `uploadKindOf`, each
  rejection of the declaration, `text` having a default value, `parseManifest` losing `text`,
  each failure of the suite, and in `files.ts` checking everything as text, fixing the encodings, letting
  a non-accepted extension pass and rejecting without removing the upload. Two survived, which go as
  minor ones (below, 1 and 3).
- **Misleading names, through `startUpload` and `completeUpload` with the database and the disk.** A zip
  called `a.xlsx.csv` or `.csv` gives `not_text`; called `a.csv.xlsx` it is saved without checking, which is
  what the connector declared. Without an extension, ending in a dot, or with a zero-width space
  after the extension, `unsupported_extension`. Capital letters are valid, and a trailing space
  (also the hard one) is trimmed before looking.
- **Nothing outside the connector reads what is saved as text.** In `apps/web` and `packages/platform` there is
  no other read of an upload's bytes: the preview and the load pass them to the connector.
- **The declaration has no shortcut.** `defineConnector` is `checkConnector`; both go through
  `parseManifest`, which returns a frozen copy, and `uploadSourceOf` reads that copy.
- **Nothing saved depends on the version.** Neither `packages/db` nor `packages/core` names it, and
  `file_upload` saves nothing of the declaration.

**Already saved uploads: of maintenance, not serious.** Measured with the database and the disk, with a
connector that stops accepting `xlsx` after the upload was saved: the preview and the load
pass the file to the connector all the same. If it is a zip, the connector rejects it with `configuration`; if its
content is text, it is loaded as a table. It loses or corrupts no data and crosses no permission: what
is read is read by the connector of the same connection. It remains as a minor one, with what "What remains open" says.

**Minor ones, for an issue**

1. **No test fixes the list of the 39 encodings** (`uploads.ts:18`,
   `uploads.test.ts:84`). It reproduces by removing `x-user-defined` from `TEXT_ENCODINGS`: everything stays
   green. Removing one is what breaks a connector that declares it.
2. **An assertion compares with itself** (`manifest.test.ts:306`). "Lo declarado queda tal
   cual" compares `ROWS.resource.upload` with `ROWS.resource.upload`, not with what
   `parseManifest` returns. Another test covers it ("acepta un manifiesto de cada familia y lo devuelve
   igual"), which is the one that goes red if `parseManifest` loses `text`.
3. **The condition "still open and with the same chunks" of `rejectUpload` is still without a test**
   (`apps/web/src/server/files.ts:1098`). Removing `if (!same) throw changedWhileCompleting()`,
   `files-upload-text.test.ts` and `files.test.ts` stay green. It comes from ADR 0079 and
   now the rejection for extension shares it.
4. **The error of a connector of version 2 says little** (`manifest.ts:299`,
   `apps/web/src/server/connectors.ts:36`). Measured with `buildConnectorRegistry` and an invented
   connector with `contract: 2`: the error is `Invalid connector manifest: contract: Invalid input:
   expected 3`. It does not say that the connector was written for another version, nor its `id`, nor its package.
5. **The already saved uploads** (above; `previewUpload` and `loadUpload`, `files.ts:1460` and
   `:1543`, do not look at the declaration). Besides, the guide (`guia.md:626`) says "your connector does not see that
   file" of what the text check rejects: it holds for what is completed with today's
   declaration, not for what was saved before.
6. **The suite looks only at the extensions the harness uploads.** The files connector declares three
   (`packages/connector-files/src/manifest.ts:24`) and its harness uploads only `.csv`
   (`testing/harness.ts:40`): it looks at nothing of `tsv` and `txt`. The guide now says so in section 6.
7. **Two texts stayed at version 2.** The comment of `contract.types.test.ts:236` ("El
   contrato es la versión 2") and ADR 0022, line 248, which says the version is 2 without a
   note leading to this ADR.
8. **Codex did not review the tip**: its review failed (`~/.mixto/codex-estado.sh 364`) and
   left no threads, open or closed.
