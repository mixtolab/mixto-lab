# 0079. When an upload completes, its start has to be text

Phase and task: F1

Date: 2026-11-20. Status: accepted, reviewed (see "Changes from the review", at the end).

Another pending item (requirement AR-02 of the checklist). It touches `apps/web/src/server/files.ts`, which is
not a sensitive route.

**Change of 22-Nov-2026 (team decision, another pending item, [ADR
0100](0100-the-connector-declares-which-uploads-are-text.md)):** the encodings no longer come from the
`encoding` field: the connector declares in `resource.upload.text` which of its extensions are text and
in which encodings. An extension that does not declare text does not go through this check. The rule
(`looksLikeText`, `HeadCollector`) moved, unchanged, from `files-text.ts` to
`packages/connectors/src/uploads.ts`. What follows describes the check as decided on 20-Nov-2026.

## What was happening

`completeUpload` saved any content as long as the name ended in `csv`, `tsv` or `txt`. A binary called
`datos.csv` sat in the file store for 24 hours, or longer if nobody loaded it, and only then did the
preview or the load reject it.

## Decision

On completion, while already walking the parts to compute the fingerprint (so nothing is read twice),
`completeUpload` gathers the first **8 KiB** of the file (`TEXT_SNIFF_BYTES`, in `files-text.ts`) and
decides whether they are text.

- **"It is text" means: text in one of the encodings the connector offers.** At completion it is not yet
  known which one the file will be read with: the encoding is chosen later, in the preview. The
  connection does not store it (its configuration has no fields) and the screen does not know it before
  the preview. So each one is tried, taken from the `encoding` field of the connector's manifest
  (`encodingsOf`): an encoding added tomorrow is covered without touching this rule. If the connector
  does not declare the field, only `utf-8` applies.
- For each encoding it decodes with `fatal` and in streaming mode. If it decodes, the text must not
  contain control characters that no text carries: U+0000 to U+0008, U+000E to U+0019 and U+001C to
  U+001F. Tab, LF, VT, FF, CR, ESC and SUB (U+001A, DOS end of file) are allowed. It is enough for one
  encoding to pass.
- **What separates text from binary in each.** `windows-1252` accepts almost any byte, so there the
  control characters decide, above all nulls. UTF-8 does reject invalid sequences, but a file that is
  not valid UTF-8 and is valid `windows-1252` passes, because it may be well written in that encoding.
  That is why the issue's condition ("invalid UTF-8 in the first KB") does not reject on its own: it
  came from assuming a fixed encoding. What is rejected is anything with nulls or those controls: a
  binary, an image, a PDF, UTF-16.
- **The start spread across parts** is gathered in order (`HeadCollector`). A multibyte character cut
  off at the end of the inspected window is not a failure: it is decoded in streaming mode.
- **How much is inspected and why.** 8 KiB: enough for a binary to show its controls (headers, padding),
  and small enough not to load anything extra; the reader sees what follows. A lost null after those 8
  KiB is not detected here.
- **It does not replace the check on loading.** The preview and the load read with the chosen encoding
  and `fatal` (`reader.ts`), and still reject what that encoding does not read. This check only catches
  the obvious before a binary is kept for days.

## What happens when it is rejected

It answers `validation_failed` with `details.reason = "not_text"` (language key `not_text`, es and en).
The upload is removed through the same path as `discardUpload`: it is marked "being discarded" in a
short transaction, its parts and folder are deleted outside a transaction, and its row is deleted, with
the audit `file_upload.deleted`.

- It is only removed if it is still open and with the same parts that were inspected; if a `putPart`
  changed them, it answers the conflict `upload_changed` and deletes nothing.
- **If the object store does not respond** on deleting, the upload stays `uploading` with
  `discarding_at` set, never `stored`, and the cleanup (`sweepStaleUploads`) picks it up without waiting
  the 24 hours because it is already marked. Whoever uploaded it still receives the reason `not_text`.
  If not even the mark could be written (the database went down), the upload stays open and expires
  after 24 hours like any unfinished one: it is not lost track of.

## What is assumed

That 8 KiB of the start are enough to tell a binary from text. If it fails, a binary that starts with 8
KiB of text is saved, but cannot be read: the load rejects it with `fatal` or fails while reading it,
without losing or corrupting data.

## For the tasks that follow

- The screen already shows `files.errors.not_text` (mapping in `file-upload.ts`, with a test and a case
  in the files walk).
- If the encoding is someday set per connection, this check can use it; the current check remains valid
  as a floor.
- A new connector of the files family declares its encodings through the `encoding` field of
  its manifest; without it, only `utf-8`.

## Changes from the review

A review of its own (2026-11-20), in another session and from scratch. No serious findings: the
review did not change code. The minor ones were left in the review report, for an issue.

**What the review measured and holds**

- **The rule, against real files.** Of 4,706 system binaries (compressed, images, PDF, fonts, libraries,
  audio, zip, tar) none passes. Of about 4,100 `.csv`, `.tsv` and `.txt` files it rejects 8, all with
  reason: a gzip with a `.txt` name, texts in an encoding Mixto Lab does not read (ISO-2022-KR, which
  switches character sets with U+000E) and test files that contain controls on purpose.
- **Through `completeUpload`, with the database and the disk.** UTF-8 with BOM, Windows line endings, a
  file that ends in SUB, windows-1252 with accents and with the euro sign, and a three-byte character
  split between part 0 and 1 (the 4 MiB edge), at both split points, pass. UTF-16 does not pass, with or
  without BOM.
- **Races, forcing the order with gates in the store.**
  - Two `completeUpload` calls that had both read before either claimed the row: one answers `not_text`
    and the other the conflict `upload_changed`. No row or object is left, and the retry answers
    `not_found`.
  - A `putPart` committed between the read and the rejection: conflict `upload_changed`, nothing is
    deleted, and with the new part the upload is completed.
  - A `putPart` that had already written its object when the rejection arrives: the rejection deletes
    the whole folder and the `putPart` answers `not_found`. One that arrives halfway through the
    deletion sees the mark and answers `not_found` without writing.
  - Another `completeUpload`, a `discardUpload` and `sweepStaleUploads` halfway through the deletion:
    the first two answer `not_found` and the cleanup does not touch it, because the claim is alive.
  - In no case was a `stored` upload left without its parts, an object without a row or an entry in
    `file_upload_gc`, or an `internal` error.
- **The store and the database failing.**
  - `list` fails, or `delete` fails with one part already deleted and another not: the upload stays
    `uploading` with `discarding_at` and without a claim, does not appear in the pending list, cannot be
    completed, and the next cleanup finishes it without waiting for any deadline.
  - The database fails on marking: the upload stays open and unmarked, and does appear in pending, like
    any half-done upload. A retry rejects it again and removes it. That is what "What happens when it is
    rejected" says.
  - The database fails on deleting the row, with the objects already deleted: it stays marked and
    claimed, and the cleanup takes it when the claim expires (10 minutes). It is the same path
    `discardUpload` and the cleanup already had (ADR 0052), not a new one.
- **The audit.** The rejection leaves `file_upload.deleted` with the person who uploaded. When the store
  fails and the cleanup finishes the deletion, `file_upload.expired` is left, without a person: there
  "What happens when it is rejected" claims more than what actually happens.
- **What already existed.** The only test that changed (the all-zeros part) checks the same as before.
  The `apps/web` suite passes in full (77 files, 1,138 tests), and so do `pnpm lint`, `pnpm typecheck`,
  `pnpm check:agnostic`, `pnpm build` and the files walkthrough (5 of 5, with the binary named `.csv`
  rejected on screen and the good file loaded afterwards).

**Two pieces of the fix have no test.** With each removed on purpose, all tests stay green:

- The condition "still open and with the same parts" of `rejectNotText`. It was measured without it: a
  `putPart` changes the part to text during completion, and the upload answers `not_text` and is deleted
  along with the newly uploaded part.
- The streaming read (`stream: true`) of `looksLikeText`. The split-character tests pass just the same
  without it, because `windows-1252` accepts any non-control byte. It only shows with a connector that
  offers nothing but `utf-8`.

**For the tasks that follow**

- This check runs for every connection whose connector declares `resource.upload`, and takes for granted
  that what is uploaded is text. The connector contract does not say that: `upload` declares only the
  extensions, and the content arrives as bytes. Nor does it require the field to be called `encoding`:
  that is the name the files connector uses. Today it breaks nothing, because the only connector with
  uploads reads only text.
- **Before adding an extension that is not text** (Excel arrives with task 22), it has to be decided how
  the connector says which of its uploads are text and in which encodings. It is a change to the
  connector contract and the team approves it. Without it, every `.xlsx` would be rejected with
  `not_text`, because a zip starts with controls.
