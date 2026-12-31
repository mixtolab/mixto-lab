# 0181. A reader's cells do not hold on to their chunk

Phase and task: Fix

Date: 2026-11-27. Status: accepted, reviewed. Fix (minor item of the third review). What is marked as a proposal was not asked for by the issue.

## Context

V8 keeps a text cut from another (`slice`, `substring`, `trim`) of 13 characters or more as a
view of the big text, not as a copy: while the piece lives, the whole chunk lives. The CSV
reader of `source-kit` read the file in chunks of 64 KB (`PUSH_CHARS`) and left each
cell as a `slice` of the chunk; the Excel workbook one did the same with the XML (`saxes` cuts its
texts from the chunk it receives). Whoever keeps few rows of a big file (a row limit, a
filter, an aggregation, the cache) was keeping the whole file without knowing it.

The memory calculation of the shapes (`resultMemoryBytes`, ADR 0175) weighs each text as a text of its
own. With cells like that, the heap held 8 to 18 times what was counted, and the shape queue believed it had
room where it did not (ADR 0175, "What is assumed, and what happens if it fails", the first point).

## Decision

**1. `ownText` (`packages/source-kit/src/own-text.ts`) copies a text into one of its own** and the two
readers use it at the point where they build the cell: `endField` of the CSV reader (`csv.ts`) and, in
`workbook.ts`, `unescapeText` (shared texts and texts inside the cell) and the other cell
values that come out of the XML (boolean that is not `0` or `1`, error, written date, number without
date format). What `cells.ts` does afterwards (convert, infer the type) starts from cells that are already
their own.

**2. The copy is `JSON.parse(JSON.stringify(texto))`, and only from 13 characters.** Shorter, V8
always copies and there is no need to copy again. Measured, it is the cheapest copy of those that give an
exact text of any content:

| Way of copying                           | Heap (200,000 texts of 38 characters, from chunks of 80 KB) | 1,000,000 cells through the reader (200,000 rows, 5 columns) |
| ---------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------ |
| without copying (today's reader)         | 23.90 MiB                                                   | 255 ms                                                       |
| `JSON.parse(JSON.stringify(t))`          | 12.66 MiB                                                   | 350 ms                                                       |
| `Buffer.from(t).toString()` (`utf8`)     | 12.69 MiB                                                   | 390 ms (with `isWellFormed`)                                 |
| `t.split("").join("")`                   | 12.66 MiB                                                   | 520 ms                                                       |
| `(" " + t).slice(1)`, `"" + t`, `repeat` | 18.76 to 23.90 MiB: they are still views                    | —                                                            |

How it was produced (the second column comes out of a `node --expose-gc` with the script below, one way
per run; the third, of a temporary test that reads that file with `readFile` five times, on
an M1 Pro with the machine in turn):

```js
const methods = { none: (s) => s, json: (s) => JSON.parse(JSON.stringify(s)) /* … */ };
global.gc();
const before = process.memoryUsage().heapUsed;
const keep = [];
for (let i = 0; i < 200; i++) {
  const flat = Buffer.from(
    ("v" + i + "-" + "abcdefghijklmnopqrstuvwxyz0123456789,").repeat(2000),
  ).toString();
  for (let k = 0; k < 1000; k++) keep.push(methods[which](flat.slice(k * 40, k * 40 + 38)));
}
global.gc();
console.log(((process.memoryUsage().heapUsed - before) / 1048576).toFixed(2), "MiB");
```

`Buffer` through `utf8` changes a lone surrogate half into `U+FFFD`, and through `utf16le` it turns every Latin
text into two bytes per letter (double what `resultMemoryBytes` counts); the round trip through
JSON keeps any text, also one with lone surrogate halves.

**3. What the test measures.** `retention.test.ts` reads a big file (50,000 rows, some 5 MB, in
chunks of 64 KB), keeps one row of every 25, releases the rest, cleans the heap and compares what
is left with the same rows built with texts of their own (what `resultMemoryBytes` counts, and whose
calculation `result-memory.test.ts` compares with the heap). Three cases: CSV, workbook with shared
texts and workbook with texts in the cell. It does not wait or measure time. `source-kit` cannot import
`query` (the dependency rule forbids it), which is why the reference is rows of own texts and
not the function. `own-text.test.ts` tests that the copy is exact, that it stays at one byte per letter and
that V8 still cuts as a view from 13 characters (if it moved it, that test gives red).

## Measured

With a temporary copy of `retention.test.ts` inside `packages/query` that besides printed
`resultMemoryBytes({ rows })` of the rows kept (2,000 rows; it does not stay in the repo for what was said
above), three runs:

| Case                    | Counted (`resultMemoryBytes`) | Retained with today's reader | Retained with the fix |
| ----------------------- | ----------------------------- | ---------------------------- | --------------------- |
| CSV                     | 0.89 MiB                      | 7.49 MiB (8.5 times)         | 0.58 MiB (0.66)       |
| workbook, shared texts  | 0.89 MiB                      | 8.29 MiB (9.4 times)         | 0.67 MiB (0.76)       |
| workbook, texts in cell | 0.89 MiB                      | 16.13 MiB (18.2 times)       | 0.57 MiB (0.64)       |

With the fix what is retained stays below what is counted (the calculation is a ceiling, ADR 0175); with
today's reader, from 8.5 to 18 times above. The repo test gives red in the three cases without the
copy (`AssertionError: expected 7854392 to be less than or equal to 1041410`, and the other two) and
green with it.

## What is assumed, and what happens if it fails

- **That V8 cuts as a view from 13 characters** (`SLICED_MIN_CHARS`). It was checked with
  `own-text.test.ts` against the Node 24 of this repo. If another V8 cuts it from fewer, a text of
  a few characters retains its chunk: memory ends up above what is counted, without losing
  or corrupting data, and the test gives red so that the number is adjusted.
- **That the cost of copying is acceptable.** The CSV reader takes 37% longer on 1,000,000 cells
  (350 against 255 ms; the reader alone, 146 against 98 ms). It is a cost per cell of 13 characters or more.
  Each copy leaves an intermediate text of garbage (the JSON), which the collector gathers. If it were
  too much, nothing is lost or corrupted: the reader only takes longer.
- **That the other readers of the kit already deliver texts of their own.** They were reviewed reading the code:
  `source-kit` has two text readers, the CSV one and the workbook one, and both now go through
  `ownText`. The `json` columns come out of `JSON.parse`, which gives new texts, not views (the row
  `JSON.parse(JSON.stringify(t))` of the table, 12.66 MiB, is the same copy); `serialText` builds
  new texts, and `cells.ts` only converts. What a JSON cell retains, if some day a reader
  adds another format, is covered by the rule below.

## For the tasks that follow

- Every new reader that cuts cells from a bigger text (another format, another connector that
  decodes by chunks) passes each cell through `ownText`. The test of `retention.test.ts` is
  extended by adding its case.

## Changes from the review

The review (27-Nov-2026) found two paths of the workbook reader that kept delivering the cell
cut from the XML chunk. Measured with the same 50,000 rows of `retention.test.ts`:

- **A text with `_x` that is not an escape** (`cliente_x-0000001`). `unescapeText` copied only the
  texts without `_x`; with `_x`, it returned what `replace` gives, and if no escape fits `replace`
  returns the same text, still a view of the chunk. It retained from 11 to 21 times what was counted (shared
  texts, texts in the cell and formula results). Now `unescapeText` always copies.
- **An `inlineStr` cell with `<v>` instead of `<is>`.** Its value came out as it came, without
  copying: 18.6 times what was counted. Now it goes through `ownText` like the others.

The test adds «ninguna forma de celda de un libro retiene su trozo»: each path by which a
cell of the workbook gives a text (shared, in the cell, formula, error, `inlineStr` without `<is>`, written
date, boolean that is not 0 or 1, number that is not a number), with an `_x` that is not an escape in the
names. With the previous code the first four that retained give red (`expected 9771664 to be
less than or equal to 1032260` and three more); with the fix, 11 of 11 green. A new path of
`cellValue` is added to that list.

The cost was also measured, with the texts of the table above (one way per run, three
runs): for 210,000 texts of 38 characters, the round trip through JSON takes 32 ms and `Buffer`
through `latin1` (only for ASCII, with its check) 55 ms; for 20,000 of 400, 12 and 10 ms. With
short texts, those that repeat the most, the round trip through JSON is still the cheapest exact
copy; in long ASCII-only texts `latin1` wins little, and leaves another path for the rest.
