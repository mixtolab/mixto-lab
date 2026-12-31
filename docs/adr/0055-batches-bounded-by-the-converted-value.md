# 0055. File batches are bounded by the already converted value

Phase and task: F1

Date: 2026-11-19. Status: accepted, reviewed (see "Changes from the review"). Fix (two Codex findings
on task 17: P1 of another change and P2 of another change). It touches `packages/connector-files/src/`, a
sensitive route. Anything marked as a proposal was not requested.

## What was happening

1. **The batch was measured by the file's raw text.** `reader.ts` added up the length of the cells as
   they come and cut the batch at `MAX_BATCH_CHARS` (8 Mi characters). But a `1e999` cell is five raw
   characters and, already converted to `decimal`, a thousand digits. A 1.2 MB CSV (100 columns by 2000
   rows of `1e999`) added up a million raw characters, never reached the cap, and handed over a single
   batch of **200 million characters**. With 1000 columns and the batch of 5000 rows of the load, a file
   of a few megabytes goes past 1 GB. Measured before the fix: 2000 rows of 1000 columns of `1e999`
   brought the heap to **between 1500 and 2000 MB** (1548 and 1965 in two runs).
2. **`detectDelimiter` did not finish reading the sample.** It did `push` and never `end()`: the last
   row, if the file does not end in a line break, was not counted. `"a\tb\tc"` gave comma and was read
   as a single column.

## Decision

### The batch is cut by what the already converted values weigh

- `createRowConverter` (in `cells.ts`) returns, with each row, how much it weighs once converted
  (`{ values, chars }`), and `reader.ts` adds that. The cut stays where it was: after adding the
  row, on reaching `MAX_BATCH_CHARS` or the batch's rows. A batch then weighs at most
  `MAX_BATCH_CHARS` plus a row.
- `valueChars` says how much a value weighs, in characters, depending on how it travels:

  | Value                                                           | Weight                 |
  | --------------------------------------------------------------- | ---------------------- |
  | text, decimal, date, date and time, time, binary, large integer | its length             |
  | number (small `integer`, `float`)                               | 24 (`NUMBER_CHARS`)    |
  | boolean                                                         | 5 (`BOOLEAN_CHARS`)    |
  | JSON                                                            | the length of its text |
  | null                                                            | 0                      |

  A written number never exceeds 24 characters (`-1.7976931348623157e+308`), so the fixed
  weight does not fall short. The weight of a JSON is that of its text, not of its form in memory: a
  live object occupies more than its text (proposal: accept it, see "What it costs").

### No conversion grows without a cap

Each type was checked against `toCommonValue` (`packages/connectors/src/values.ts`, which is not touched:
it is ADR 0022's contract). The most an already converted cell weighs:

| Type       | Maximum                      | Why                                                                          |
| ---------- | ---------------------------- | ---------------------------------------------------------------------------- |
| `text`     | `MAX_CELL_CHARS` (1.000.000) | it is the cell as is; the reader lets nothing more through                   |
| `decimal`  | 1002                         | `MAX_NUMBER_DIGITS` (1000) digits, the point and the sign; with more, `null` |
| `integer`  | 1001                         | up to 1000 digits and the sign; with more, `null`. Up to 2^53 it is a number |
| `float`    | 24                           | a number                                                                     |
| `boolean`  | 5                            |                                                                              |
| `date`     | 10                           | `AAAA-MM-DD`                                                                 |
| `datetime` | 30                           | `AAAA-MM-DDTHH:mm:ss.fffffffffZ`                                             |
| `time`     | 18                           | `HH:mm:ss.fffffffff`                                                         |
| `binary`   | its cell                     | base64 text that already came so                                             |
| `json`     | see below                    | it can grow: `1e20` is four characters and is saved with twenty-one          |

Only JSON had no cap per type. That is why, **in `connector-files`**, a value that once converted
weighs more than `MAX_CELL_CHARS` is a `configuration` error that names the row and the column, never
the value (the same as for a value that does not fit its type). The check holds for all types, not only
JSON: if tomorrow one grew, the cap catches it without anyone needing to remember. The test
`cells.test.ts` walks the worst case of each type.

### How much a batch and a row can weigh

This section reads as the review left it (see "Changes from the review"):

- **An already converted cell**: at most `MAX_CELL_CHARS`, 1,000,000 characters.
- **A row**: at most `MAX_ROW_CHARS` (8.388.608, the same number as `MAX_BATCH_CHARS`), both in the file
  (with its separators, quotes and line break) and once converted. A longer row is a `configuration`
  error. Typical rows are far smaller: a row of 1000 decimals of `1e999` weighs 10⁶.
- **A batch**: it is cut when what its already converted values weigh **or** what its rows occupy in the
  file reaches `MAX_BATCH_CHARS`, whichever happens first, or at the number of rows the caller asks for
  (`maxBatchRows`; the load asks for 5000). It then weighs at most `MAX_BATCH_CHARS` plus a row: less
  than twice `MAX_BATCH_CHARS`, both ways.
- **What waits to be converted** (the raw text): a raw batch goes out at 2000 rows or at
  `MAX_BATCH_CHARS` of text read, and that is looked at every 64 KB of text (`PUSH_CHARS`), not every
  chunk. At most that cap plus a 64 KB piece and a row wait, whatever size the chunks the file arrives
  in.

Checked with the issue's file: with 100 columns by 2000 rows of `1e999`, the largest batch
dropped from 200,000,000 characters to 8.4 million, and with 1000 columns by 2000 rows the heap
peak dropped from 1500 to 2000 MB to **215 MB** (the peak includes what the collector had not yet released: they are
thousand-character strings created and thrown away nonstop).

### The delimiter counts the last row

`detectDelimiter(sample, complete = true)` finishes reading the sample (`end()`) before deciding,
so `"a\tb\tc"` gives tab. Two cares:

- `end()` goes in its own `try`, apart from that of `push`. If the file ends with unclosed quotes,
  `end()` throws, and that does not discard the separator: the earlier rows already spoke. Mixed, a
  `;` file whose end has a loose quote would have turned into comma.
- If the sample is only the start of the file (cut at 64 KB), `reader.ts` passes `complete = false`: its
  last chunk may be incomplete and does not count, as before. With one exception: if the sample brings
  no whole row (a first row longer than 64 KB, of a single line), the half row is the only thing to
  decide with, and it is counted. Without that exception, the issue's defect remained in a one-row file
  of more than 64 KB.

**What it assumes, and what happens if it fails.** It assumes that the file's first rows (up to 30, of
the first 64 KB) tell the separator of the whole file. If they do not, the file is read with the wrong
separator: almost always a single wide column, or a value that does not fit its type, and the load fails
with a `configuration` error that asks to check the separator. The person chooses it by hand in the
preview. Nothing is lost or corrupted: no table is saved until the load finishes.

## Proposals (not requested)

- Having the cap check apply to all types, not only JSON.
- Fixed weights for number (24) and boolean (5), instead of measuring the text.
- From the review: making a row's cap the same number as a batch's (8.388.608). A row of more than 8 MB
  no longer loads; before, it did.

## What it costs

- **The weight of a JSON is that of its text.** A live object occupies several times its text
  (`[{},{},…]`: three characters per object, tens of heap bytes). A JSON batch of 8 Mi
  characters may occupy a few hundred MB. It is the only type whose weight in memory is not that of its
  text; the others are strings or numbers.
- **Batches come out smaller with many numeric columns.** A number weighs 24 even if written
  with three digits, so with 1000 numeric columns a batch is some 350 rows and not 5000.
  There are more batches, not more memory.
- **An already converted value of more than a million characters fails the load** (before only the
  raw cell of more than a million failed). It can only happen with JSON.
- **The load into the database does not change**: `server/files.ts` still asks for 5000 rows per batch, and the
  connector cuts earlier if they weigh too much.

## For the tasks that follow

- **22 (remote file) and 23 (online spreadsheet):** if they read rows with their own reader, they measure the batch
  by the already converted value, not by the source's text. `valueChars` and `createRowConverter`
  of `cells.ts` serve as is.
- **A new connector with values that grow on converting** (decimals with exponent, JSON) sets its
  own cap per cell and per batch: the contract (`toCommonValue`) bounds numbers to a thousand digits,
  but not a JSON.
- **Whoever changes `MAX_ROW_CHARS`** changes the most a batch weighs: it is `MAX_BATCH_CHARS` plus a
  row. (Before the review a row's cap came from `MAX_CELL_CHARS` times `MAX_ROW_CELLS`.)

## Changes from the review

A review of its own (Fable 5.2, high effort, 2026-11-19). Three serious findings, all three fixed with
their test; the measurements are of live memory after garbage collection.

1. **A row had no cap.** It could weigh `MAX_ROW_CELLS` times `MAX_CELL_CHARS`, 10⁹ characters, and
   "the cap plus a row" bounded nothing: the only thing that stopped it was `UPLOAD_MAX_MB`, which is
   200 but the installation may raise up to 10,240. With the default value it was already enough: a
   row of JSON cells `[{},{},…]` occupies some 20 times its text (measured: 205 MB with 10 cells of
   a million, 613 MB with 30): by that account, a 200 MB file of a single row would go past
   4 GB.
   **Fix:** `MAX_ROW_CHARS`. The CSV reader counts what the current line occupies and fails
   as soon as it passes the cap, without finishing gathering it (blank lines do not count); and
   `createRowConverter` fails if the already converted row passes the same cap, which can happen even if
   in the file it fits (ten lists of `1e20` are 2 million raw and 8.8 million converted).
   Both are `configuration` errors; the second names the row. Checked in the app with the
   failure in the third batch: a new table is not left, and a table with data keeps it.
2. **The raw batch depended on the size of the chunks.** If there already was a batch, it was looked at after
   reading each whole chunk, and the contract (`stream()`) does not say what size a chunk is. A
   4 MB chunk of one-character rows is two million rows in a single batch, and the first
   stayed held the whole read: an 8 MB file like that left **901 MB** alive (the PR said
   "bounded" and 76 MB). **Fix:** the text is given to the reader in 64 KB pieces
   (`PUSH_CHARS`) and between one and the other it looks whether there is a batch. The same file leaves less than 1 MB
   alive.
3. **The weight by what was converted stopped looking at the file's text.** In main the batch was cut
   by raw text; the PR changed it to converted, and removed the only bound on what a batch
   retains from the file. A text value that is not very short is a piece of the chunk read and
   keeps it alive whole (measured: one of 20 characters does, one of 5 does not). With rows of a short text and a JSON of a million spaces (22
   characters converted, a million in the file), main handed over batches of 9 rows and the PR a single one
   of 100 that retained 95 of the file's 100 MB. **Fix:** the CSV reader says how much
   text each row occupied (with the preceding blank lines) and the batch keeps two counts, the
   converted and the raw, and is cut by the first that reaches the cap.

**What is left bounded and how.** A batch retains at most `MAX_BATCH_CHARS` plus a row of converted
values, and from the file that same stretch plus the chunks at its two edges (a value retains its
whole chunk, and whoever hands over the file sets the chunk size: 4 MB in the app).

**What it assumes, and what happens if it fails.** That a real row does not occupy more than 8 MB. If one
exceeds them, the load fails with a `configuration` error that says so; nothing half done is saved.

**Minor ones that remain** (left for an issue, not fixed here):

- The weight of a JSON is the length of its text, and alive it occupies some 20 times more: a JSON batch at
  the cap (16 Mi characters) reached **383 MB** alive. It is bounded and does not depend on the file or on
  the configuration, but it is the heaviest that remains. Proposal: add a cost per node to the batch's
  weight, without touching the cell's cap.
- A null weighs 0, and a row shorter than the header is filled up to its width: a batch of
  empty rows is bounded only by `maxBatchRows` times the width (5000 by 1000 values, some 40 MB with
  today's load; measured 57 MB). Proposal: that each value weigh at least 1.
- The separator, with the first row cut inside quotes: `a;b;"…` without any whole row
  in the sample gives comma, and the file is read in a single column without warning. It depends on
  how it arrives split (in a single chunk it reads fine). It is seen in the preview and chosen by hand.
- The sample is not 64 KB: it is everything read until passing 64 KB, that is, the whole first chunk (4 MB
  in the app), and `detectDelimiter` walks it four times although it only counts 30 rows.
- The PR's memory test (1000 columns of `1e999`, less than 300 MB) measures the heap without
  forcing the collector: its result depends on when it collects. Today it passes with margin (215 MB).
- The PR says that without the fix the whole of `cells.test.ts` fails (23 tests); 22 fail, and 30 in
  total, not 31.
