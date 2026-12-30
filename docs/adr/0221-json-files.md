# 0221. JSON files as a source

Phase and task: F1b · 1

Date: 2026-12-26. Status: accepted, reviewed. F1b task 1 (N3). It does not change the
connector contract. What is marked as proposal was not asked for.

## What the task asks

"JSON files: uploaded or read from a link, an object store or a cloud folder,
with the file reader that already exists". Finished when the same file gives the same table uploaded
or read from outside, nested objects are flattened with a written rule and an invalid file
fails saying where.

## Decision

**It is not a new connector.** JSON is one more format of `@mixto/source-kit/file-reader`, and the
file connector and the remote file one gain it at once. The extensions are `json` (one document) and
`jsonl` and `ndjson` (JSON Lines). The remote file one adds `json` and `jsonl` to its formats.

### Which shapes are read

| Shape                            | Example                       | How                                 |
| -------------------------------- | ----------------------------- | ----------------------------------- |
| A list of objects                | `[{…}, {…}]`                  | Directly                            |
| The list inside an object        | `{"datos": {"filas": [{…}]}}` | Option `recordsPath`: `datos.filas` |
| One object per line (JSON Lines) | `{…}` line break `{…}`        | File `.jsonl` or `.ndjson`          |

`recordsPath` is written like that of the API connector: keys separated by points, and a number for
a position inside a list. Without it, a file that is an object fails and the error names the
properties that do have a list. Which one to use is not guessed.

**Not read:** rows that are lists (`[[1,"a"],[2,"b"]]`), rows that are loose values, an object
whose properties are the rows (`{"a1": {…}, "a2": {…}}`), data by columns
(`{"id": [1,2]}`), comments, trailing commas, `NaN` or `Infinity`, a key with a point inside
`recordsPath`, or rows spread across several lists of the same file.

### How it is flattened

The rules follow those of the API connector (ADR 0036):

- The columns come from **all** the rows, in the order in which they appear.
- A nested object opens into columns `padre.hijo` up to `flattenDepth` levels (3 if not said).
- A list stays whole in a JSON column: one row of the file is one row of the table.
- A field that in some rows is an object and in others comes null or empty does not add a separate column.
  If in some it is an object and in others a value, `a` and `a.x` remain.
- Two paths with the same name (`"a.b"` and `a` → `b`) stay as `a.b` and `a.b_2`, like two
  repeated headers of a CSV. A repeated key inside an object is an error: `JSON.parse`
  keeps the last and loses the other silently.

### Types

What the JSON says is respected: number, boolean and text. A text that looks like a number or boolean
(`"007"`, `"10"`, `"true"`) is still text. **Proposal:** two classes of text are taken for what
they are, because JSON has no way of saying them: dates, dates and times and times (the same as in a
CSV), and decimals in quotes (a column whose texts are all numbers with the decimal
mark chosen on the connection, such as `"125.90"` with a point or `"125,90"` with a comma, is decimal). No
currency, country or language is assumed, and no property name changes how its value is read. That is how the amounts of many exporters come out, also the reference data
generator. The person changes any type in the preview.

No number is rounded: an integer or a long decimal arrives with all its digits. The JSON type
keeps floating-point numbers, so a list with a number that does not fit exactly stays as
text, and asking for it as JSON is an error.

### The reader is our own

`JSON.parse` needs the whole file in memory, loses digits and does not always say where the
failure is (and its message repeats a piece of the file). `json.ts` reads as it arrives, keeps only the
row in progress, checks the whole document (also what is not rows) and fails with line and
column without repeating values. It adds no dependencies. Caps: those of a row and a value of a CSV, 1000
columns and 100 levels of nesting.

The file is always walked twice, also with the types already chosen, because the columns
come from all the rows. In a remote file, the two downloads have to give the same bytes
(as in a CSV without chosen types).

### The preview says where

The preview of an uploaded file returned only the class of the error. Now it also sends what
the connector said (line and column, or row and column), as the load already did. It holds for CSV and
Excel.

## Saved versions

The options of a resource add `recordsPath` and `flattenDepth`: the saved version moves to 3
in the file connector and to 2 in the remote file one. What was before holds as is, with its test.

## Changes from the review

1. **A number with many zeros jammed the whole process.** Checking whether it fits exactly used
   `/0+$/`, which takes the square of the length: with 200,000 zeros, 15 s without serving anyone; with a
   value at the cap, minutes. Now the zeros are removed by counting.
2. **The memory was not bounded.** The cap of a row was of text, and a `{}` is three
   characters in the file and about 400 bytes read: a row of 8 MB went past 1 GB. A
   cap of 200,000 values per row is added, counting those inside its objects and lists, and for building
   batches a row weighs the larger of its text and its values. A row that goes over the cap fails
   saying where. That cap is new: a list of more than 200,000 very short values that before
   would have fit in a cell is no longer read.
3. **The preview sent the whole JSON columns** to the browser (up to 20 rows of megabytes).
   Now a long object or list travels as its trimmed text, the same as a text. It holds
   also for the preview of a resource of any connector.
4. **A JSON read from outside did not say where it failed.** The preview of a resource showed only
   the class of the error, and without a preview it cannot be loaded. Now it sends what the connector said,
   like that of an uploaded file and like the load (it holds for any connector; secrets are
   removed by the vault).
