# 0100. The connector declares which uploads are text

Phase and task: F1

Date: 2026-11-22. Status: accepted, reviewed (see "Changes from the review", at the end). Other pending
(N4, a contract the team approves, approved on 2026-11-22 with the recommended options), with the team's
decision of 22-Nov-2026: **the connector declares it**. It changes the connector contract ([ADR
0022](0022-connector-contract.md), second round in [ADR
0066](0066-second-round-of-the-connector-contract.md)) and the text check of an upload ([ADR
0079](0079-when-an-upload-completes-its-start-is-text.md)). It touches sensitive routes:
`packages/connectors/src/` and the `src/manifest.ts` of each connector. It comes before task 22, which
adds Excel. Anything marked as a proposal was not requested.

## What was happening

Since ADR 0079, on completing an upload the platform checks that the first 8 KiB are text, and rejects
it with `not_text` otherwise. This ran for every connection whose connector declares `resource.upload`,
as if every upload were text. The contract said no such thing: `upload` declared only the extensions.
And the encodings it was checked against came from the resource field called `encoding`, which is the
name the files connector uses; without that field, only `utf-8`. With the first non-text extension (an
`.xlsx`, which is a zip and starts with `PK\x03\x04`), every file of that extension would have been
rejected with `not_text`.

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
- `text` says which of those are text and which encodings each may use. **An accepted extension not
  listed in `text` is not text.** There is no default: if none is text, `text: []`. It is the same rule
  ADR 0066 applied to the dialect's new field: a default would be a guess about the connector's files.
- It is a list of entries, one per extension, and not an object with the extension as key. In an object,
  a repeated extension would vanish before reaching the check (and `checkConnector` also receives
  connectors that did not go through the compiler), and an extension named like a property every object
  has (`constructor`) would read something it should not.

### 2. The encodings the platform knows

`TEXT_ENCODINGS` (in `packages/connectors/src/uploads.ts`): the 39 of the web's encoding standard
(WHATWG Encoding), with their names, minus `replacement`, which reads nothing. It is what the platform's
text decoder (`TextDecoder`) reads, and a test checks that the installation's runtime builds each one
and reports it under that same name. A connector declares its encodings with those names. An alias for
the same encoding is rejected, and the error says which name to use
(`"latin1" is another name for "windows-1252": write "windows-1252"`).

### 3. What `defineConnector` and `checkConnector` reject

Both go through `parseManifest`, so the check exists once, in `manifest.ts`. Each problem is reported
with its location and a message saying what is missing or wrong:

| Declaration                                           | Location                             | Problem                                                                             |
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

`text` is mandatory: a connector written for version 2 that declares `upload` does not include it. The
version number exists to signal that, as in ADR 0066. `CONNECTOR_CONTRACT_VERSION` goes to 3, and a
connector written for 2 is rejected on registering it. The repo's five connectors, the template and the
fakes change the number; those that declare uploads (files and `memory-rows`) add their `text`.

### 5. The check on completing an upload

`completeUpload` (`apps/web/src/server/files.ts`) no longer reads any field of the resource. Using the
saved name's extension and the installed connector's declaration (`uploadKindOf`):

- **Declared text:** checked as before (ADR 0079), with the declared encodings.
- **Accepted but not text:** there is no text check. The fingerprint is computed and it is saved; its
  contents are the connector's responsibility, which reads it in preview and load and fails with
  `configuration` if it cannot.
- **No longer accepted** (proposal): the upload may have started under another version of the connector,
  since it lives up to 24 hours and the manifest is read on completion. If the installed version no
  longer accepts its extension, nobody can read it: it is removed like a non-text one, with
  `unsupported_extension` (the reason and message key `startUpload` already had). It does not fall into
  "not text, passes", which would store, unchecked, something nobody can read.

A name's extension comes from a single function (`uploadExtensionOf`: what follows the last dot,
lowercased), also used by `startUpload`, so both look at the same extension. `rejectNotText` became
`rejectUpload`, with the reason as a parameter: the deletion path is the same.

### 6. The definition of text moves into the contract (proposal)

`looksLikeText`, `TEXT_SNIFF_BYTES` and `HeadCollector` lived in `apps/web/src/server/files-text.ts`.
They move, unchanged, to `packages/connectors/src/uploads.ts`, with their tests (`uploads.test.ts`). So
the platform and the conformance suite (point 7) use it identically, without a copy, and a connector
author can read exactly what the platform checks. The cost: "what is text" becomes part of the contract,
and changing it later is a contract change.

### 7. The conformance suite

The `manifest` check, which runs for every connector, additionally checks that what the test source
uploads matches the declaration:

- it only uploads if the connector declares `resource.upload`;
- each file has an accepted extension;
- the beginning of each file with a text extension is text in one of its encodings, by the platform's
  rule. Otherwise the platform would reject the connector's test file before the connector ever saw it.

And conversely (added by the review, as a proposal): **a connector that declares `resource.upload` tests
it**. One of the two tables the suite reads from a `tabular` or `api` connector (`types` and `long`) has
to arrive as an uploaded file. Otherwise the suite would read no upload and the declaration would pass
without anyone checking it. The slow read does not count, because it is not read.

It looks at the reads of the suite's five tables and the slow read; for the slow one, only the name (it
takes a long time to deliver everything and `activeWork` counts it). The two tables the suite reads are
always examined, whether or not they have a path; of the others, only one with odd names that the source
could not create is skipped. From each file it reads only the 8 KiB the platform examines. It extends
`manifest` rather than being a new check: a new one would be skipped in every connector without uploads,
and would change the files connector's list of passed checks (the task requires that none of its tests
change) and the count of 26 in the guide and the template.

### 8. What each connector declares

- **Files:** its three extensions are text, in `utf-8` and `windows-1252`, the ones its reader can read
  (`FILE_TEXT_UPLOADS`, taken from `ENCODINGS`). It is what was checked before, now declared: none of
  its tests change.
- **`memory-rows`** (fake): `csv`, text in `utf-8`, which is the only thing it reads. Its harness
  uploads the `long` table as CSV (since the review): it reads from the catalog and also receives files.
- **The template** declares no uploads; its manifest brings a comment with the example.

## What changes for existing data

**No stored data changes schema, and there is no conversion.** The manifest is not stored in any
database (each connector builds it at load), nor is the contract version: no file in `packages/db` or
`packages/core/schemas` names it. Stored uploads (`file_upload`) do not record what the connector
declared: it is read on completion. An upload open during the upgrade follows point 5.

## What it costs

- A number in each connector and a list in those with uploads. Likewise for anyone writing one.
- **A broad encoding loosens the check.** With `utf-16le` or one that decodes almost any byte
  (`windows-1252`, `x-user-defined`), more non-text files pass. The check is still a floor (ADR 0079):
  what passes is read by the connector with the chosen encoding.
- **What is not text is not checked by the platform.** A 200 MB binary with a non-text extension is
  stored in full until preview or load reject it, or until it expires (24 hours). That is what the team
  asked for: it is the connector's responsibility.
- The suite checks that the test file is text in some declared encoding, not that the connector reads
  them all. The guide says so, in "Lo que la suite no comprueba".

## What is assumed, and what happens if it fails

- **The installation's decoder reads the 39 encodings.** A test checks this on the tests' Node (24, with
  full ICU). If an installation ran on a runtime lacking some encoding, `looksLikeText` skips it
  (without breaking the check): a file that is only text in that encoding is rejected with `not_text`,
  visibly to the uploader, saving nothing and touching nothing stored.
- **The manifest read on completion is the installed connector's.** If it changed since the upload
  started, the current one applies (point 5): at worst the upload is removed and uploaded again. Nothing
  stored is lost: an incomplete upload is not yet a table.

## What remains open

- Nothing in the contract. What another change's review left (the `not_text` message, which names "CSV,
  TSV or text"; reading the whole file before rejecting, and the rest) stays in that issue: it was not
  touched here.
- An already stored upload whose extension the installed connector stopped accepting can still be viewed
  and loaded: that already happened before this change, and the extension is only checked on completion.
  It is now inconsistent with what happens on completion (point 5), and deciding what to do about it is
  another task. It loses or corrupts no data: what is stored stays as it was, and it is read by the
  connector, which checks its contents.

## For the tasks that follow

- **Task 22 (remote file, with Excel).** It declares `xlsx` in `extensions` and not in `text`: the
  platform does not check it as text and saves it; the Excel reader checks its contents and fails with
  `configuration` if it is not a workbook it can read. If the same connector reads CSV, it declares
  `csv` in `text` with the encodings its reader can read. Today the text check applies only to what a
  person uploads (`completeUpload`): if the remote file takes another path, that path decides whether to
  use it, with the same declaration (`uploadKindOf`).
- **A new connector with uploads.** `contract: 3`, and its `text`. The guide explains it in section 5.
- **Whoever changes what is text** (`looksLikeText`): it is in the contract, in `uploads.ts`. The
  platform and the suite use it, and changing it is a contract change.
- **Another change** (limits that are not finite numbers) touches `defineConnector`, `checkConnector`
  and the suite: here `connector.ts` was not touched except in its tests (the number and one new test).

## How it is tested

- **The contract** (`packages/connectors`): `manifest.test.ts` (version 3, a version-2 upload that is
  rejected, and each nonsensical declaration with its location and message), `connector.test.ts` (that
  `defineConnector` and `checkConnector` reject it) and `uploads.test.ts` (the text rule, which came
  from the app; that the platform reads each encoding under that name; a name's extension; how a
  connector classifies a file).
- **The suite** (`conformance.test.ts`, "lo que sube la fuente de prueba calza con lo declarado"): a
  broken version for each new failure (a non-accepted extension, a non-text file under a text extension,
  another encoding, a connector without uploads that receives files, the slow read with another
  extension), the same non-text content under a non-text extension, that the slow read's content is not
  read, that only 8 KiB of a long file are read, and that a table the source could not create (the
  odd-names one) is not read. From the review: a connector that declares uploads and whose test source
  uploads neither of the two tables the suite reads does not pass, and what is uploaded for one of those
  two is examined even if the source gives it no path. The five connectors of the repo, the template and
  the three fake ones pass it (`pnpm conformance:connectors`, 9 harnesses).
- **The app** (`apps/web/src/server/files-upload-text.test.ts`, with the database and the disk, and
  invented connectors): an `.xlsx` declared non-text is saved, in one and in two chunks, and the same
  bytes as `.csv` give `not_text`; with only UTF-8 declared, a windows-1252 CSV is rejected even if the
  `encoding` field offers it; without an `encoding` field and with windows-1252 declared, it passes; and
  an extension the installed connector no longer accepts is removed with `unsupported_extension`, while
  one already saved is returned as is.
- **They fail with the previous code** (measured by restoring the code and running the tests): with all
  the previous code, the app's invented connector does not even register (schema 2 had no `text`). With
  only `files.ts`'s check reverted (the encodings of the resource's `encoding` field, or `utf-8` if
  there is none, checking everything uploaded), seven of the app's eight fail; the
  zip-bytes-named-`.csv` one passes, since it was rejected before too. Without the `manifest` extension
  in the suite, five of the eight in the new `describe` fail; the three where the uploads match, which
  expect no failure, pass.
- **The files connector stays the same:** its tests do not change, and `files.test.ts`'s text tests pass
  unchanged.

## For the team

The new contract, plainly:

1. **A connector that receives files says, for each file type it accepts, whether it is text and in
   which encodings it may come.** Anything it accepts and does not declare as text is not text. There is
   no default: if none is text, it says so with an empty list.
2. **The encodings are the web standard's**, by name: the 39 the platform can read. Any other name is
   rejected, and the error says which to use.
3. **At registration, nonsensical declarations are rejected**, with an error saying what is missing and
   where: a text type without an encoding, an unknown or repeated encoding, a repeated type or one not
   among the accepted ones, or a missing list.
4. **On completing an upload**, what the connector declares as text is checked as before, with its
   encodings. The rest skips that check and the connector validates it when reading. An `.xlsx` is no
   longer rejected as "not text".
5. **The conformance suite** checks, for every connector, that what its test uploads matches what it
   declares.
6. **The contract goes to version 3.** A connector written for version 2 does not register. There is no
   stored data to convert.

What the plan left open and I chose, each with its alternative:

- **A list by file type** (recommended). The alternative, an object `{ csv: [...] }`, is shorter to
  read, but a repeated type silently disappears.
- **The standard's 39 encodings** (recommended). The alternative is a short list (`utf-8`, `utf-16le`,
  `utf-16be`, `windows-1252`): less to maintain, but the platform would be choosing for the connector,
  and adding one later takes another change. Adding breaks nobody; removing does.
- **The definition of text moves into the contract** (proposal, recommended), so the suite uses the same
  one as the platform. The alternative is keeping it in the app and having the suite ignore content.
- **A file whose type the installed connector no longer accepts is removed on completion** with "this
  type of file is not accepted" (proposal, recommended). The alternative is letting it through
  unchecked.
- **The check goes inside `manifest`** rather than as a new check, so that no files-connector test
  changes.

## Changes from the review

A review of its own (2026-11-22), in another session and from scratch, with Fable 5.2
(`claude-fable-5-2`) and high effort. The done condition is met. One serious finding,
**maintenance-level** (it is in the suite: it loses or corrupts no data and opens no access), fixed in
the review PR with two tests that fail without the fix. It changes none of the five choices the team
approved. The minor findings go to an issue.

**The serious finding: the suite's check passed without examining anything, via two paths.**

1. **A connector that declares uploads and whose harness uploads nothing.** `assertUploadsFit` looked
   only at what the harness uploaded (`checks.ts:297` before the review,
   `if (upload === undefined) continue`): if it uploaded nothing, `manifest` passed silently. That was
   the case of `memory-rows`, which declares `upload` and whose harness read everything from its
   catalog. Of the 9 harnesses in `pnpm conformance:connectors`, only the files connector's exercised
   the check. The guide already said "an omission without a reason does not pass".
2. **Uploads for a table without a path were not examined.** To avoid reading a table with odd names
   that the source could not create, every table whose `path` returned `undefined` was skipped
   (`checks.ts:286` before the review). That also skipped tables the connector does read. Measured with
   the files connector: with a harness giving no path for `long` and that table uploaded as `long.json`,
   an extension the connector does not accept, the whole suite passed (12 passed, 0 failures).

_Fix_ (`packages/connectors/src/conformance/checks.ts`):

- The two tables the suite reads from a `tabular` or `api` connector (`types` and `long`,
  `READ_TABLE_KEYS`) are always examined, whether or not they have a path. The "no path" skip stays only
  for the two with odd names, the only ones the harness may not create.
- If the manifest declares `upload` and neither of those two arrives uploaded, `manifest` fails and says
  what to do. The slow read does not count: its content is not read.
- The memory harness uploads `long` as CSV when its connector declares uploads
  (`packages/connectors/src/testing/memory-harness.ts`). With that, `memory-rows` passes the same checks
  as before, now with one read of an uploaded file each.

_Tests_ (`conformance.test.ts`): "un conector que declara subidas y cuya fuente de prueba no sube nada
no pasa" and "lo que se sube para una tabla que la suite lee se mira aunque no tenga ruta". Both fail
with the previous code. Removing any line of the fix turns some test red.

**It is a new obligation on harnesses, and the review's proposal.** Whoever declares `upload` uploads at
least one of the two tables the suite reads. It was not part of what the team approved. Today it only
changes the fake connector; the files one already uploaded all five. The guide says it in step 4 and in
section 5.

**What the review measured and holds**

- **The four counts of the PR reproduce.** With the previous `manifest.ts`, the app's 8 tests fail; with
  `files.ts`'s check reverted, 7 of the 8; without the `manifest` extension, 5 of the 8 in the new
  `describe`; and `pnpm conformance:connectors` gives 9 harnesses with 0 failing.
- **Breaking each rule on purpose turns it red.** 34 changes, one at a time: a name's extension (first
  dot instead of last, no lowercasing), the text rule (`fatal`, streaming decode, control characters,
  skipping an unknown encoding, the 8 KiB), `uploadKindOf`, each declaration rejection, `text` having a
  default, `parseManifest` dropping `text`, each suite failure, and in `files.ts` checking everything as
  text, hard-coding the encodings, letting a non-accepted extension through and rejecting without
  removing the upload. Two survived and go in as minor findings (below, 1 and 3).
- **Misleading names, through `startUpload` and `completeUpload` with the database and disk.** A zip
  called `a.xlsx.csv` or `.csv` gives `not_text`; named `a.csv.xlsx` it is saved without checking, which
  is what the connector declared. Without an extension, ending in a dot, or with a zero-width space
  after the extension, `unsupported_extension`. Uppercase is accepted, and a trailing space (including a
  non-breaking one) is trimmed before checking.
- **Nothing outside the connector reads stored content as text.** Neither `apps/web` nor
  `packages/platform` reads an upload's bytes anywhere else: the preview and the load pass them to the
  connector.
- **The declaration has no shortcut.** `defineConnector` is `checkConnector`; both go through
  `parseManifest`, which returns a frozen copy, and `uploadSourceOf` reads that copy.
- **No stored data depends on the version.** Neither `packages/db` nor `packages/core` names it, and
  `file_upload` stores nothing from the declaration.

**Already stored uploads: maintenance-level, not serious.** Measured with the database and disk, with a
connector that stops accepting `xlsx` after the upload was stored: preview and load still pass the file
to the connector. If it is a zip, the connector rejects it with `configuration`; if its content is text,
it loads as a table. It loses or corrupts no data and crosses no permission: the same connection's
connector reads it. It remains a minor finding, as "What remains open" says.

**Minor findings, for an issue**

1. **No test fixes the list of the 39 encodings** (`uploads.ts:18`, `uploads.test.ts:84`). Reproduce it
   by removing `x-user-defined` from `TEXT_ENCODINGS`: everything stays green. Removing one is what
   breaks a connector that declares it.
2. **An assertion compares with itself** (`manifest.test.ts:306`). "Lo declarado queda tal cual"
   compares `ROWS.resource.upload` with `ROWS.resource.upload`, not with what `parseManifest`
   returns. Another test
   covers it ("acepta un manifiesto de cada familia y lo devuelve igual"), which is the one that goes
   red if `parseManifest` drops `text`.
3. **`rejectUpload`'s "still open and with the same chunks" condition still has no test**
   (`apps/web/src/server/files.ts:1098`). Removing `if (!same) throw changedWhileCompleting()`,
   `files-upload-text.test.ts` and `files.test.ts` stay green. It comes from ADR 0079, and the extension
   rejection now shares it.
4. **The error for a version-2 connector says little** (`manifest.ts:299`,
   `apps/web/src/server/connectors.ts:36`). Measured with `buildConnectorRegistry` and an invented
   connector with `contract: 2`: the error is
   `Invalid connector manifest: contract: Invalid input: expected 3`. It does not say the connector was
   written for another version, nor its `id` or package.
5. **Already stored uploads** (above; `previewUpload` and `loadUpload`, `files.ts:1460` and `:1543`, do
   not check the declaration). Also, the guide (`guia.md:626`) says "your connector does not see that
   file" about what the text check rejects: that holds for uploads completed under the current
   declaration, not for ones stored before.
6. **The suite only examines the extensions the harness uploads.** The files connector declares three
   (`packages/connector-files/src/manifest.ts:24`) and its harness uploads only `.csv`
   (`testing/harness.ts:40`): nothing about `tsv` and `txt` is checked. The guide now says so in
   section 6.
7. **Two texts still say version 2.** The comment at `contract.types.test.ts:236` ("El contrato es la
   versión 2") and ADR 0022, line 248, which says the version is 2 without a note pointing to this ADR.
8. **Codex did not review the tip**: its review failed (`~/.mixto/codex-estado.sh 364`) and left no
   threads, open or closed.
