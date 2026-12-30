# 0128. Spreadsheet dates are read from the cell format, not its display

Phase and task: F1

Date: 2026-11-23. Status: accepted, reviewed. F1 fix, N3. It touches sensitive paths
(`packages/connector-*/src/`) and had its own review: four serious findings, fixed (see "Changes from
the review"). Anything marked as a proposal was not requested. Decision (a) below was made by the
orchestrator on 23-Nov-2026. Decision (b) of the same day (values, formats and a second value read)
**was replaced** by section 4, also by orchestrator decision, after the review.

## What was happening

ADR 0095 asked for the values with `valueRenderOption=UNFORMATTED_VALUE` and
`dateTimeRenderOption=FORMATTED_STRING`: so dates arrived as displayed. A real-spreadsheet test showed
it: in an `es_ES` spreadsheet, a date column with the provider's auto-applied format arrives as text
`04/03/2031`, is inferred `text`, and the date is ambiguous (4 March or 3 April?). The type depended on
the spreadsheet's locale and the person's cell formatting.

## Decision

### 1. Values, as a serial number

`spreadsheets.values.get` asks for `valueRenderOption=UNFORMATTED_VALUE` and
`dateTimeRenderOption=SERIAL_NUMBER`. Per the provider's public docs (API v4 discovery document and the
"Date and Number Formats" guide), dates, times, date-times and durations then arrive as numbers: days
since 30 December 1899 (1900 counts as a common year, hence that epoch), time as a day fraction. The
number **carries no zone**: they "are based on the spreadsheet's time zone", not its locale. So the date
comes out the same in `es_ES`, `en_US` and `de_DE`.

### 2. Which cell is a date: its format, fetched together with its value

A serial number is just a number. What marks a cell as a date is `effectiveFormat.numberFormat.type`
(`DATE`, `TIME`, `DATE_TIME`). It is requested with `spreadsheets.get` under the same read-only scope
(`spreadsheets.readonly`: the discovery document lists it for that method and the connection test
already uses it). That request, the **cell request**, carries:

- `ranges`: the cells from the values read, **only in columns containing a number** (a text-only column
  cannot hold dates: dates arrive as numbers). One range per run of consecutive columns
  (`'Hoja'!A1:A500` and `'Hoja'!D1:E500`), from the requested range's corner, with as many rows as
  arrived. Not the requested range: a large, nearly empty sheet would return a row per grid row. With
  more than 12 runs, or over 2,000 characters in the URL, the closest are merged; in-between text
  columns get requested too.
- `fields=sheets(properties(gridProperties(rowCount,columnCount)),data(startRow,startColumn,rowData(values(effectiveValue(numberValue,stringValue,boolValue,errorValue/type),effectiveFormat/numberFormat/type))))`:
  per cell, value and format type only (no format pattern or error message), and per sheet, grid size
  (section 4). With a `fields` mask the provider ignores `includeGridData` (per its docs).
  Default-format cells have no `effectiveFormat`; formulas carry the computed format. `effectiveValue`
  is an `ExtendedValue`: "dates, times, and date-times are represented as doubles in `SERIAL_NUMBER`
  format", and absent means "the cell has no data".
- `prettyPrint=false`, like the values read (see "Payload size").
- Cells for **all** rows are requested, not a first-rows sample (as the issue proposed): with a sample,
  a differently formatted cell further down would be silently misread. A test puts the difference in row
  5,001.
- The response has one block per range (`Sheet.data` docs), each stating its start (`startRow`,
  `startColumn`, zero when omitted). There must be exactly one block per requested range, at its corner,
  with no extra rows or cells: otherwise `unavailable`.
- With `ranges`, only the sheets those ranges touch come back (`spreadsheets.get` reference: "limiting
  the range returns only the portions of the spreadsheet that intersect the requested ranges"). There
  must be exactly one sheet, with its size: otherwise `unavailable`.

The conversion (`providers/serial-dates.ts`) turns the cell into ISO text, then normal inference applies
(`@mixto/source-kit/cells`, unchanged):

| Cell format            | Text                               | Column type        |
| ---------------------- | ---------------------------------- | ------------------ |
| `DATE`, whole day      | `2031-03-04`                       | `date`             |
| `DATE_TIME`            | `2031-03-04T08:15:30`              | `datetime`         |
| `TIME`, 00:00 to 24:00 | `08:15:30`                         | `time`             |
| `DATE` with a time     | `2031-03-04T12:00:00` (not lost)   | `datetime`         |
| `TIME` outside the day | `36:00:00` (a duration), as before | `text`             |
| day outside 1 to 9999  | the number as it is                | that of the number |

The fraction is rounded to the millisecond (08:15:30 is inexact in floating point) and written without
trailing zeros. Anything within half a millisecond of midnight rolls to the next day, deliberately.

### 3. Orchestrator decision (a): wall-clock time, no zone

Date-times arrive **without `Z`**: `2031-03-04T08:15:30`. The same form a zoneless `timestamp` from
another source takes in Mixto Lab (the Postgres connector yields `datetime` for `timestamp` without
zone, and the common values contract says no `Z` means "a wall clock time without zone: it is shown as
it is, without converting"). No new form invented.

Why: the cell has no zone. Converting to an instant would mean choosing for nonexistent or repeated
hours at DST changes, and any rule there invents data. So the spreadsheet zone (`properties.timeZone`)
is neither needed nor requested. No zone or currency is hard-coded. Discarded: a UTC instant using that
zone; if ever wanted, the change fits in `serial-dates.ts` and its tests.

### 4. Value and format in the same response, compared cell by cell

Replaces the orchestrator's decision (b) of 23-Nov-2026, by their own same-day decision after the
review. (b) read values, then formats and, only if some number fell on a date cell, values again,
comparing the two value reads. The review showed that is not enough (see "Changes from the review",
serious findings 1 and 2): what decides whether something is a date is read in the other request, and
two equal value reads say nothing about what happened in between.

**The governing condition: no value may come out with another value's format.** So a cell's format is
only used if it arrived, in the same response, together with the same value the values read had in that
place:

1. The sheet's **grid size** is requested alone (`spreadsheets.get` with
   `fields=sheets(properties(gridProperties(rowCount,columnCount)))` and the same range): rows and
   columns, with data or not (`GridProperties` reference: "the number of rows in the grid"). It precedes
   the values to pin that read too.
2. Values are read. With **no numbers** in the sheet, done: **2 requests** (dates arrive as numbers, so
   none are possible).
3. With numbers, cells are requested (section 2): **3 requests**, dates or not, more if chunked. Each
   cell request returns the grid size again, which must match step 1: inserting or deleting a row or
   column always changes it, even if shifted cells equal their neighbors. And each requested cell's
   value is compared with the read:
   - numbers, text and booleans must be identical;
   - an empty cell in one must be empty in the other (or an empty string, what a formula showing nothing
     yields);
   - a formula error is compared by kind: text in the values read, `errorValue` in the cells read (see
     "Open cases").
4. If **any** cell differs, or the grid size changed, the spreadsheet changed meanwhile: it is logged
   (`The spreadsheet changed while it was read`) and everything restarts from step 1. The warning
   carries the attempt number and what revealed it: size (`changed: "size"`) or a cell, with its row and
   column within the read and the value kind on each side (`read: "number"`, `answered: "empty"`). Never
   a spreadsheet value. It shows which assumption below failed without looking at the spreadsheet. After
   **3 attempts**, `unavailable` (`The spreadsheet kept changing while it was read`). There is no extra
   value read.

Delivered: the first read's values (one response) with the formats that accompanied those same values.
Cells are requested **even when all types are overridden** (`typeOverrides`): otherwise a `date` column
would receive the serial number.

A cells response of the wrong shape (missing or extra block, wrong corner, extra rows or cells,
non-cells, different sheet count, or no grid size) is immediately `unavailable`, not counted as a
change. A well-shaped one not matching the read values (shorter rows, a format without value, a
different number) counts as a change: retried, ending in `unavailable`. Before the review, a response
without cells silently left dates as numbers.

**If only the format changes** (someone turns a number column into dates mid-read), no value changes and
nothing is retried: each cell has its format at request time. With one cell request, the sheet as of
that moment comes out. With chunks (below), already requested rows come out as numbers (`47911`) and the
rest as dates (`2031-03-04`): the column is mixed, hence `text`, and each cell's text matches what the
sheet would give before or after. Nothing is corrupted; the next refresh makes it all dates.

#### Open cases, with their example

- **Formula errors are compared by kind, not text.** The values read delivers text
  (`#DIV/0! (Function DIVIDE parameter 2 cannot be zero.)`, seen in another change), the cells request
  an `errorValue` with type. The docs do not say the text can be derived from the type, so it is not
  compared: two different errors, or an error where the read had text, are indistinguishable. No data
  changes: text never depends on format, and the values read's text is delivered.
- **Number-free columns are neither requested nor compared.** A text edit in the `cliente` column
  between requests goes unseen. The values read, a single response, comes out: the old text, intact.
- **Rows identical in everything compared cannot be told apart by value.** If a row or column is
  inserted or deleted between requests, the grid size shows it even when shifted cells equal their
  neighbors: everything restarts.

#### Dated exception: moving identical rows between chunks

Grid size misses changes that neither grow nor shrink it: **moving** rows (cut-paste, or sorting by a
text column). If moved rows equal their neighbors in every requested column, values miss it too. Within
one cell request it does not matter, value and format arrive together. It only matters in **chunked**
reads (cells over about 8 MiB), and only if those equal rows differ in format.

- **The example.** A 60,000-row sheet with the same `47911` in every column and one date-formatted row.
  Mid-read, after the first chunk, someone moves that row from above (already requested) to below (not
  yet).
- **What comes out.** The date row appears twice (`2031-03-04` above where it was and below where it
  landed) and one number row is missing. Moved the other way, the date is absent and there is an extra
  number. Values are the read's; a cell just gets an equal-valued neighbor's format. No warning.
- **Why not solvable yet.** It needs a spreadsheet version number changing on any edit. The spreadsheet
  read-only scope lacks it, and requesting the file-data scope would widen access to all the account's
  files, not just the chosen one.
- **What bounds it.** It takes all at once: a chunked read, a block of rows equal in all numeric columns
  (no varying identifier), differing formats within it, and a move exactly between chunks. The next
  refresh fixes it.
- **The test** pins today's output ("excepción con fecha: mover una fila entre dos trozos…") so a fix
  shows up. Its issue stays open.

### 5. Payload size: no indentation, numeric columns only, chunked

Every request's bytes count against the read budget (`maxBytesRead`): the sum of grid size (about 70
bytes), values and all cells, including discarded attempts and oversize chunks. Each response also has a
cap (16 MiB, `MAX_RESPONSE_BYTES`).

Before the review, the format request was a single one for all columns: its response alone hit the 16
MiB cap long before values did, and a sheet main loads stopped loading (see "Changes from the review",
serious finding 3). Now:

- **`prettyPrint=false` on all requests.** The provider indents and line-breaks unless told not to (a
  common discovery-document parameter, true by default). Measured on the simulator, which now does the
  same, with the ordinary sheet: values drop from 149.8 to 69.7 bytes per row, and the pre-review format
  request from 1,147 to 305.
- **Only numeric columns** (section 2).
- **Row chunks when needed.** The first chunk is sized from the maximum a row can weigh; later ones from
  the previous chunk's actual row weights, targeting 8 MiB per response (half the cap). A chunk still
  over the cap is halved and re-requested; a single row that does not fit is `limit_exceeded`. Each
  chunk is compared the same way, so a change between chunks is detected and everything restarts.

**Rows loaded, measured on the simulator** (which indents by default, like the provider; default 200 MB
budget, `UPLOAD_MAX_MB`). "Ordinary" is a 10-column order sheet with four date or formatted columns;
"all dates", four date columns; "sparse", 30 currency-formatted, mostly empty columns; "plain", three
unformatted columns.

| Sheet     | main    | The PR before the review | With the review | Read per row (main → review) |
| --------- | ------- | ------------------------ | --------------- | ---------------------------- |
| Ordinary  | 94,383  | 14,624                   | 240,681         | 178 → 622 bytes              |
| All dates | 182,235 | 19,922                   | 491,144         | 92 → 407 bytes               |
| Sparse    | 53,240  | 2,981                    | 110,879         | 315 → 1,804 bytes            |
| Plain     | 337,743 | 128,935                  | 899,534         | 50 → 124 bytes               |

With the default budget, the reviewed version loads more than main in all four, since values come
unindented and cells need not fit one response. What costs more is bytes read: 2.5 to 5.7 times main's
per row. So **with a small budget the reviewed version loads less than main**: with `UPLOAD_MAX_MB=16`,
main loads the ordinary sheet up to about 90,000 rows, the reviewed one about 25,700. It happens when
the budget is below 16 MiB times that ratio (42 to 96 MB depending on the sheet); left as an issue (see
"For the tasks that follow"). Figures are the simulator's: its indentation is `JSON.stringify` with two
spaces; the real provider's may weigh differently.

A sheet at the limit makes up to about 24 cell requests (200 MB in 8 MiB chunks). The provider's public
quota is 60 reads per minute per user; a 429 is waited out and retried like any request.

## The user-typed range

The cell-request corner comes from the range. So it does not depend on how the provider reads a reversed
range, the range **is normalized before any request** (`D10:A1` as `A1:D10`, `20:3` as `3:20`, `D5:B` as
`B5:D`), and an unlocatable one is rejected as `configuration` without reaching the provider: row zero,
or a first side without a row and a second with one (`A:D5`, which could be `A1:D5` or `A5:D`). And
since every requested cell is compared with the values read, a miscalculated corner would now give an
error, not a misplaced date.

## Changes to already loaded data

- On refresh a table keeps its types (ADR 0091). A column left `text` with `04/03/2031` now receives
  `2031-03-04`: no failure, but the visible value changes and queries splitting that text break.
  Existing `date` columns are unchanged. To get `date`, use "Change and load again".
- A date header now yields an ISO name (`2031-03-04`, previously `04/03/2031`): on refresh that column
  is renamed.
- A saved resource with a now-invalid range (`A:D5`) fails on refresh with `configuration`, fixed by
  writing the full range.
- No installations have users today, so no migration: no saved document or connection version changes.
- A **mixed** column (dates with text or numbers, or `DATE` with `DATE_TIME`) is still text. Only the
  display changes: a date cell reads `2031-03-04`, not `04/03/2031`.

## What is assumed and what happens if it fails

None of this could be checked against the real provider: it goes to another change's spreadsheet check.
In no case is data altered.

- **That a date typed into an auto-formatted cell carries a date `effectiveFormat`.** If not, the column
  arrives as serial numbers (`integer` or `decimal`): nothing lost or corrupted, and obvious.
- **That `SERIAL_NUMBER` applies with `UNFORMATTED_VALUE`.** The documentation says so (the guide: "when
  you call `spreadsheets.values.get` with `valueRenderOption` set to `UNFORMATTED_VALUE`…
  `SERIAL_NUMBER` (the default) returns them as decimal serial numbers"). Otherwise dates arrive as text
  and the column is `text`, as before.
- **That both requests write a cell's value identically**: same number, text and boolean. They are
  compared parsed, not as response text, so character encoding does not matter. If the provider wrote
  them differently (fewer digits in one), the sheet would never load: three attempts and `unavailable`,
  with the log warning (cell and value kind on each side). A visible error, not bad data.
- **That zero, `FALSE` and empty string appear in `effectiveValue`.** The docs say an absent field means
  no data. If the provider omitted a zero, a sheet with a zero would not load (`unavailable`).
- **That formula errors arrive as text in the values read and `errorValue` in the cells read.** The
  former was seen in another change; the latter is from the docs. Otherwise a sheet with an error in a
  numeric column does not load (`unavailable`).
- **That there is one block per range, with its corner.** Per the `Sheet.data` docs. Otherwise
  `unavailable`.
- **That with `ranges` only the requested sheet returns, with grid size.** Per the `spreadsheets.get`
  and `GridProperties` references. If all, none, or no size came back, no sheet would load
  (`unavailable`): visible on first load.
- **That inserting or deleting a row or column always changes that size.** That is what it measures.
  Otherwise the shifted-identical-rows case remains, as in the dated exception.
- **That `prettyPrint=false` is honored.** Otherwise responses weigh more: chunks split themselves and
  bytes read rise. No corruption.
- **That a normalized range's values start at its first cell.** Otherwise requested cells do not match
  the read values and the result is `unavailable`.
- **That the simulator displays dates like the real spreadsheet.** Written from public docs. `es_ES`
  (`04/03/2031`) was seen on the real spreadsheet; `en_US` comes from doc examples (`9/26/2008`,
  `3:59:00 PM`, `9/26/08 15:59:00`); `de_DE` (`04.03.2031`) follows that locale and was not checked.
  Irrelevant to connector correctness (it never reads date text), only to the test showing it used to
  fail.
- **A `TIME` of more than a day is a duration** (`[h]:mm`): comes out as text, as before. It assumes the
  provider marks them `TIME`; with another type they would arrive as numbers. So a date-time stored in a
  time-formatted cell comes out as hours since the epoch (`1149872:15:00`), as text.
- **A self-changing formula** (`NOW()`) may differ between the two requests and force a retry: a clear
  error, never bad data.

## How it is tested

- `providers/serial-dates.test.ts`: the epoch and the documentation's examples (2.5 is 1 January 1900
  noon, 33.625 is 1 February 15:00), rounding, midnight, durations, years 1 and 9999, the A1 rectangle,
  and range normalization or rejection.
- `dates.test.ts`, against the simulator:
  - a date column in `es_ES`, `en_US` and `de_DE` arrives as `date` with the right date (and the
    premise: the simulator displays them three different ways);
  - date-time (identical across three zones), time, `DATE` with time, duration, out of range, currency,
    percentage and scientific;
  - mixed columns, and a date or number in row 5,001 (no sampling);
  - **2 requests** without numbers (size and values) and **3** with numbers, dates or not, in that
    order; cells even with overridden types; only numeric columns, one range per run, and merged runs;
    range normalization and rejection; the mask, `prettyPrint=false`, the scope and zero writes;
  - a changing spreadsheet: a cell changing once (second attempt loads), a row inserted before the
    cells, **an undone change** (row deleted and restored), **a column inserted on the left**, a row
    inserted when the only date is in the last row, a changing text, checkbox or empty cell, a
    format-only change, a formula error, and a cell changing on every read (three attempts,
    `unavailable`, log without values);
  - payload: bytes read sum values and cells (one byte less is `limit_exceeded`), unindented it weighs
    under half, the ordinary sheet's ratio, a 60,000-row sheet requested in chunks and loaded whole, a
    change between chunks, and an oversize chunk being split;
  - the log: attempt and what revealed the change (size, or cell and value kind on each side), never a
    value or error message;
  - grid size: a row inserted between values and cells requests, between size and values, and between
    chunks, always within a block of identical rows with differing formats; a deleted row and an
    inserted column; and the dated exception (row moved between chunks: duplicated or missing);
  - malformed cell responses (twenty shapes: `unavailable`, no retry), ones not matching the read sheet
    (six: retry, then `unavailable`), a provider omitting grid size (four shapes: `unavailable` without
    reading anything) and provider errors on size or cell requests.
- Each rule was tested by deliberately breaking it (see "Changes from the review").
- The conformance suite and the walkthrough `planilla.spec.ts`, unchanged.

## For the tasks that follow

- **Measure against the real spreadsheet:** cell vs value payload with and without indentation, that
  automatic dates carry their format, how durations are marked, and the "What is assumed" items: both
  requests writing numbers identically, zero being present, how errors arrive, one block per range and
  what the provider does with reversed ranges.
- **The dated exception** (section 4): moving identical rows with different formats between chunks. Its
  issue stays open until there is a way to detect that the spreadsheet changed.
- **With a small budget the reviewed version loads less than main** (section 5). Bytes read could drop
  by comparing only what is needed, or a spreadsheet's default budget could rise; goes to an issue.
- **Discarded attempts count in the budget.** A sheet over half the budget that changes once mid-read
  gives `limit_exceeded` instead of loading on the second attempt.
- **If instants were ever wanted** for date-times, the zone is in `properties.timeZone` and a rule for
  nonexistent or repeated hours is missing.
- **Another spreadsheet provider:** its adapter delivers dates as ISO text like this one, under the same
  condition: no value with another's format.

## Changes from the review

Own review (2026-11-23), in a separate fresh session, Fable 5.2, high effort. It did not pass clean:
four serious findings, all fixed in the review PR, each with tests failing without the fix. The first
three concerned decision (b): they went to the orchestrator, who replaced it with section 4 and
requested section 5.

**Serious finding 1 (phase-level): with numbers and no date cells, a date came out as its number.**

- **What happened.** The 2-request path (values and formats, no second read) rested on "without date
  cells nothing is converted, so the race cannot corrupt". But if cells shifted between the requests,
  date formats no longer landed on numbers, no date was seen, and the read ended silently.
- **Reproduced.** Sheet `cliente, fecha`: a column inserted on the left just before the formats request.
  `fecha` arrived as `47911`: `integer` on a new load, silently `"47911"` if the saved column was
  `text`, an error if `date`. Same with a row inserted above when the only date was in the last row. One
  change sufficed.
- **Tests.** "una columna insertada a la izquierda antes de las celdas no deja una fecha como su
  número" and "una fila insertada arriba, con la única fecha en la última fila, tampoco".

**Serious finding 2 (phase-level): an undone change left a number as a date.**

- **What happened.** The second value read compared values with values. A change undone within the
  window (delete and restore a row, insert and undo) leaves both reads equal while the formats read in
  between are shifted.
- **Reproduced.** A row deleted before the formats request and restored before the second read: a `500`
  came out as `1901-05-14` and a date as `47912`, with no warning or retry.
- **Test.** "un cambio que se deshace (una fila borrada y repuesta) no deja un valor con el formato de
  otro": now every attempt sees the cells do not match the read values.

**The fix for findings 1 and 2** is section 4: the format arrives with its cell's value and is used only
if that value matches the read. Writing it exposed a corner the value comparison misses: a row inserted
between requests within a block of identical rows with different formats. The orchestrator decided to
close it with grid size, requested before the values and on each cell request, leaving what even that
misses (moving identical rows between chunks) as a dated exception.

**Serious finding 3 (maintenance-level): a sheet main loads stopped loading.**

- **What happened.** The formats request was a single, indented one for all columns: its response alone
  hit the 16 MiB per-response cap even with budget to spare. The PR called it "a sheet that barely fits
  today", with a fixed 4.4x ratio.
- **Measured.** The ratio depended on the sheet: 4.4 ordinary, 8.6 all dates, 17 sparse with formatted
  columns (unindented). With 60,000 ordinary rows, main's adapter loaded and the PR's gave
  `limit_exceeded`. Indented, like the provider, per section 5's table: from 94,383 rows to 14,624
  ordinary, and 53,240 to 2,981 sparse.
- **The fix.** Section 5: no indentation, numeric columns only, chunked. With the default budget it
  loads more than main on all four measured sheets.
- **Tests.** "una hoja cuyas celdas no caben en una respuesta se pide por trozos de filas, y
  carga entera", "si un trozo pesa más de lo calculado y no cabe, se parte en dos y carga igual" and
  "las celdas se piden solo de las columnas que traen algún número".
- **What is left.** With a small budget it loads less than main: goes to an issue.

**Serious finding 4 (phase-level, unverifiable against the provider): the corner of a reversed range.**

- **What happened.** The formats corner came from the range's first side as typed, and the block check
  compared against that same computation. With `D10:A1`, if the provider normalizes, values come from
  `A1` while formats were requested from `D10`: a number would silently read as a date. The assumption
  was not listed. The real provider's behavior could not be checked; the simulator returns nothing for
  reversed ranges.
- **The fix.** "The user-typed range", above: normalized before requesting, unlocatable ones rejected.
  And since section 4, a miscalculated corner gives an error, not a misplaced date.
- **Tests.** "un rango escrito al revés se pide ordenado" and "un rango que no se puede ubicar se
  rechaza sin pedir nada al proveedor" (`dates.test.ts`), and the `canonicalRange` ones
  (`serial-dates.test.ts`).

**Run without failures.**

- Serial conversion against Postgres: 20,039 instants from year 1 to 9999 (`timestamp '1899-12-30'` plus
  days and milliseconds), no differences. Edges: 29 February 1900 does not exist (60 is 28 February, 61
  is 1 March), negative fractional numbers follow the timeline (`-1,25` is 28 December 1899 18:00), and
  outside years 1 to 9999 the number stays.
- The gate on the undeclared PR flagged exactly what the PR declared (conformance suite, five
  `connector.test.ts` tests and the two renames), with the same figures.
- With the review, the gate flags more main `connector.test.ts` tests: all that read a sheet, because
  main's simulator does not answer the grid size request. The per-file declaration covers them all, so
  they were separated by hand: main's `connector.test.ts` and `conformance.test.ts` against the reviewed
  code and simulator pass 93 of 96; the three failures changed on purpose (two inspected the last
  request, one pinned the read parameters).
- Deliberately breaking three PR rules gave the PR's stated red counts (no second read, 5; no corner
  check, 2; always reading it, 4).
- Secrets and permission: the cells request uses the same read-only token, is a `GET`, and its errors
  echo nothing from the provider.

**Every new rule, deliberately broken, went red** (37 rules; red tests in parentheses, out of the 200 in
`dates.test.ts`, `connector.test.ts` and `serial-dates.test.ts`):

- Comparison: not comparing numbers (8), texts (1), checkboxes (1) or empty cells (1); not accepting an
  error as text (2); comparing nothing (12); comparing only date-formatted cells (9); formats shifted
  one row (37).
- Attempts and log: a single attempt (19); proceeding without rereading (10); cell value in the log (2).
- Payload: not counting cells (4) or the oversize chunk (1) against the budget; requesting values (3) or
  cells (4) indented; requesting all columns (2); not merging runs (1); not chunking (3); not splitting
  an oversize chunk (1); a wider mask (1).
- Response shape: not checking the block corner (2); not counting blocks (1); accepting a repeated block
  (1), extra rows (1) or cells (1), or a non-numeric corner (1).
- Grid size: ignoring it (5); taking it from the first cells request instead of before the values (4);
  accepting its absence (4) or two sheets (2); requesting it after values (11) or indented (1).
- Range: no normalization (6); accepting row zero (2) and `A:D5` (2).

Two did not go red at first (empty cells and the oversize chunk): tests were added and everything rerun
on the final code. With the pre-review adapter, 52 of `dates.test.ts`'s 90 tests fail, including those
for serious findings 1, 2 and 4 and grid size.

**Minor findings, not fixed here** (go to an issue):

- A time within half a millisecond of 24:00 comes out `24:00:00`, inferred `time`; likewise a duration
  of exactly 24 hours.
- A date-time in a time-formatted cell comes out as hours since the epoch (`1149872:15:00`), as text.
  Requesting the format pattern would tell times from durations.
- A day outside years 1 to 9999 arrives as the number, not null as other connectors do (ADR 0022). A PR
  decision, marked as a proposal.
- The provider's convention for negative fractional serials is undocumented: the timeline is followed.
- Discarded attempts count in the budget (see "For the tasks that follow").
- The simulator does not model merged cells, hidden rows or named ranges: the adapter treats them no
  differently, and the cell-by-cell comparison errors if they did not fit.
- A number-free sheet now makes 2 requests, not 1: grid size is requested before knowing whether there
  are numbers. Requesting it only when cells are needed would force reading values twice on sheets with
  numbers, the majority.
- The PR's log said "four" main tests changed and its declaration "5": both true (four edited, five
  failing with main's simulator), but confusing.
