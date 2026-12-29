# 0128. A spreadsheet's dates are read by the cell's format, not by how it is displayed

Date: 2026-11-23. Status: accepted, reviewed. Fix, N3, of F1. It touches sensitive
paths (`packages/connector-*/src/`) and went through its own review: four serious findings,
fixed (see "Changes from the review"). What is marked as a proposal was not asked for. Decision
(a) further down was taken by the orchestrator on 23-Nov-2026. Decision (b) of the same day (values,
formats and a second reading of values) **was replaced** by section 4, also by
decision of the orchestrator, after the review.

## What was happening

ADR 0095 asked for the values with `valueRenderOption=UNFORMATTED_VALUE` and
`dateTimeRenderOption=FORMATTED_STRING`: a date arrived as the cell displays it. The test against a real spreadsheet showed it: in an `es_ES` spreadsheet a date column with the
format the provider applies on its own arrives as text `04/03/2031`, the column is inferred `text` and
the date is left ambiguous (4 March or 3 April?). The type depended on the spreadsheet's language and on
how the person formatted the cell.

## Decision

### 1. Values, as a serial number

`spreadsheets.values.get` asks for `valueRenderOption=UNFORMATTED_VALUE` and
`dateTimeRenderOption=SERIAL_NUMBER`. According to the provider's public documentation (API v4 discovery
document and the "Date and Number Formats" guide), with that a date, a time, a
date with time or a duration arrives as a number: the days since 30 December 1899 (the
year 1900 counts as a common year, so that is the epoch), with the time as a fraction of the day. The
number **keeps no zone**: they "are based on the spreadsheet's time zone" and not on its language. That is what
makes the date come out the same in `es_ES`, `en_US` and `de_DE`.

### 2. Which cell is a date: its format, which arrives together with its value

A serial number is a number like any other. What says the cell is a date is
`effectiveFormat.numberFormat.type` (`DATE`, `TIME`, `DATE_TIME`). It is asked for with
`spreadsheets.get`, with the same read-only permission (`spreadsheets.readonly`: the
discovery document lists it for that method and the connection test already uses it). That request, the
**cell request**, carries:

- `ranges`: the cells that arrived in the values reading, **only of the columns that bring
  some number** (a column of text only cannot have a date: a date arrives as a
  number). There is one range for each stretch of consecutive columns (`'Hoja'!A1:A500` and `'Hoja'!D1:E500`),
  from the corner of the requested range and with as many rows as arrived. Not the requested range: a whole
  sheet with a large and nearly empty grid would bring one row for each row of the grid.
  If there are more than 12 stretches, or their text goes past 2,000 characters in the address, the
  closest ones are joined; the text columns left in between are asked for all the same.
- `fields=sheets(properties(gridProperties(rowCount,columnCount)),data(startRow,startColumn,rowData(values(effectiveValue(numberValue,stringValue,boolValue,errorValue/type),effectiveFormat/numberFormat/type))))`:
  of each cell, its value and the type of its format, nothing more (neither the format pattern nor the message
  of an error), and of the sheet, the size of its grid (section 4). With a `fields` mask the
  provider ignores `includeGridData` (its documentation).
  A cell with the default format brings no `effectiveFormat`; a formula brings the calculated
  format. `effectiveValue` is an `ExtendedValue`: "dates, times, and date-times are
  represented as doubles in `SERIAL_NUMBER` format", and with no field "the cell has no
  data".
- `prettyPrint=false`, the same as the values reading (see "What it weighs").
- The cells of **all** the rows are asked for, not of a sample of the first ones (as the
  issue proposed): with a sample, a cell further down with another format would be read wrong silently. There is a
  test with the difference in row 5,001.
- The answer brings one block per range (documentation of `Sheet.data`), and each block says where
  it starts (`startRow` and `startColumn`, which are zero when they are not written). There must be
  exactly one block per range asked for, each at its corner, without more rows or more cells than
  asked for: if not, `unavailable`.
- With `ranges`, the answer brings only the sheets that those ranges touch (reference of
  `spreadsheets.get`: "limiting the range returns only the portions of the spreadsheet that
  intersect the requested ranges"). There must be a single sheet, with its size: if not,
  `unavailable`.

The conversion (`providers/serial-dates.ts`) leaves the cell as ISO text and from there the
usual inference goes on (`@mixto/source-kit/cells`, unchanged):

| Cell format            | Text                               | Column type        |
| ---------------------- | ---------------------------------- | ------------------ |
| `DATE`, whole day      | `2031-03-04`                       | `date`             |
| `DATE_TIME`            | `2031-03-04T08:15:30`              | `datetime`         |
| `TIME`, 00:00 to 24:00 | `08:15:30`                         | `time`             |
| `DATE` with a time     | `2031-03-04T12:00:00` (not lost)   | `datetime`         |
| `TIME` outside the day | `36:00:00` (a duration), as before | `text`             |
| day outside 1 to 9999  | the number as it is                | that of the number |

The fraction is rounded to the millisecond (08:15:30 is not exact in a floating point number) and is
written without trailing zeros. What is less than half a millisecond from midnight moves to the
next day, on purpose.

### 3. Decision (a) of the orchestrator: the time is wall clock time, without a zone

A date with time arrives **without `Z`**: `2031-03-04T08:15:30`. It is the same form in which a
`timestamp` without zone from another source reaches Mixto Lab (the Postgres connector gives `datetime` for the type
`timestamp` without zone, and the common values contract says that without `Z` it is "a wall clock time without
zone: it is shown as it is, without converting"). No new form was invented.

Why: the cell keeps no zone. Converting it to an instant would require deciding which hour is one that
does not exist or repeats at the clock change, and any rule there is inventing a datum. With this the
spreadsheet's zone (`properties.timeZone`) is not needed and is not asked for. No zone and no currency is
fixed in the code. The discarded alternative is an instant in UTC with that zone; if it
were wanted, the change fits in `serial-dates.ts` and its tests.

### 4. Value and format in the same answer, compared cell by cell

It replaces decision (b) of the orchestrator of 23-Nov-2026, by a decision of theirs of the same day after
the review. (b) read the values, then the formats and, only if some number fell on a
date cell, the values again, and compared the two readings of values. The review showed
that this is not enough (see "Changes from the review", serious ones 1 and 2): what decides whether there is a date is
precisely what is read in the other request, and two equal readings of values do not say what happened
in between.

**The condition that rules: no value may come out with another value's format.** For that the
format of a cell is only used if it arrived, in the same answer, together with the same value that the
values reading brought in that place:

1. **The size of the grid** of the sheet is asked for, alone (`spreadsheets.get` with
   `fields=sheets(properties(gridProperties(rowCount,columnCount)))` and the same range): how many
   rows and columns it has, with data or without (`GridProperties` of the reference: "the number of
   rows in the grid"). It goes before the values so as to tie that reading too.
2. The values are read. **Without any number** in the sheet, that is all: **2 requests** (a date arrives
   as a number, so there is no possible date).
3. With numbers, the cells are asked for (section 2): **3 requests**, whether it has dates or not, and more if they go
   in chunks. Each cell request brings the grid size again, which has to be that
   of step 1: inserting or deleting a row or a column always changes it, even if the shifted
   cells are identical to their neighbors. And for each cell asked for, its value is compared with that of the
   reading:
   - a number, a text and a yes or no have to be identical;
   - an empty cell in one has to be empty in the other (or be an empty text, which is what
     a formula that shows nothing gives);
   - a formula error is compared by what it is: text in the values reading and `errorValue`
     in the cells one (see "Open cases").
4. If **any** cell differs, or the grid size is not the same, the spreadsheet
   changed in between: it is noted in the log (`The spreadsheet changed while it was read`) and
   everything is repeated from step 1. The warning carries the attempt number and what it was noticed in: the size
   (`changed: "size"`) or a cell, with its row and column within what was read and the kind of
   value on each side (`read: "number"`, `answered: "empty"`). Never a value of the spreadsheet. It serves
   to know which of the assumptions further down failed without looking at the spreadsheet. At **3
   attempts**, `unavailable` (`The spreadsheet kept changing while it was read`). There is no other
   values reading.

What is delivered are the values of the first reading (a single answer) with the formats that
accompanied those same values. The cells are asked for **even if all the types come
corrected** (`typeOverrides`): if not, a `date` column would receive the serial number.

A cells answer that does not have the requested shape (a block is missing, there is one too many, it starts at another
corner, it brings more rows or cells, something that is not a cell, another number of sheets, or it does not bring the
grid size) is `unavailable` at once and does not count as a change. One that does have
the shape but does not bring the values of the reading (shorter rows, a format without its value, another
number) counts as a change: it is repeated and ends in `unavailable`. Before the review, an
answer without cells left the dates as numbers, silently.

**If only the format changes** (someone turns a number column into a date while it is being read), no
value changes and there is nothing to repeat: each cell comes out with the format it had when it was asked for.
In a reading with a single cell request the sheet of that moment comes out. In one by chunks (further
down), the rows of the chunks already asked for come out as numbers (`47911`) and the others as dates
(`2031-03-04`): the column is left mixed and is `text`, and the text of each cell is the same as
the sheet would give before or after the change. Nothing is corrupted; the next refresh leaves it all
as dates.

#### Open cases, with their example

- **A formula error is compared by what it is, not by its text.** The values reading
  delivers it as text (`#DIV/0! (Function DIVIDE parameter 2 cannot be zero.)`, seen in another change) and
  the cells request as `errorValue` with its type. The documentation does not say that the text can be
  built from the type, so it is not compared: two different errors, or an error where the reading brought
  a text, are not told apart. It changes no datum: a text never depends on its format, and what
  is delivered is the text of the values reading.
- **Columns without any number are not asked for or compared.** If someone changes a text of the
  `cliente` column between the two requests, it is not seen. What comes out is the values reading, which is
  a single answer: the text from before, whole.
- **Two rows identical in everything that is compared are not told apart by their values.** If between
  two requests a row or a column is inserted or deleted, the grid size says so,
  even if the shifted cells are equal to their neighbors: everything is repeated.

#### Dated exception: moving identical rows between two chunks

What the grid size does not see is a change that neither enlarges nor shrinks it: **moving**
rows (cutting and pasting, or sorting by a text column). If the moved rows are equal to their
neighbors in all the columns asked for, the values do not see it either. Within a cell request it does not
matter, because value and format come together. It only matters in a reading **by chunks** (the
cells weigh more than about 8 MiB), and only if those equal rows have different formats.

- **The example.** A sheet of 60,000 rows with the same `47911` in all its columns, and a single
  row with a date format. While it is being read, after the first chunk, someone moves that row from
  above (already asked for) downwards (not yet asked for).
- **What comes out.** The date row comes out twice (`2031-03-04` above, where it was, and below,
  where it ended up) and one number row is missing. Moved the other way round, the date does not come out and there is one
  number too many. The values are those of the reading; what changes is that a cell comes out with the format of
  a neighbor of equal value. There is no warning.
- **Why it cannot be done yet.** It would take a version number of the spreadsheet that changes with
  any edit. The read-only permission for spreadsheets does not give it, and asking for that of the file
  data would widen what the connection can see to all the files of the account, not only
  what the person chose.
- **What bounds it.** It takes all of this together: a sheet read by chunks, a block of rows
  equal in all the columns with numbers (without an identifier that changes), different formats
  within that block, and a move just between two chunks. The next refresh corrects it.
- **The test** pins down what comes out today ("excepción con fecha: mover una fila entre dos trozos…"),
  so that a fix is seen. Its issue stays open.

### 5. What it weighs: without indentation, only columns with numbers and by chunks

The bytes of each request count in the reading's budget (`maxBytesRead`): what is read is the
sum of the grid size (about 70 bytes), the values and all the cells, also those of an
attempt that was discarded and of a chunk that did not fit. Besides, each answer has its cap (16
MiB, `MAX_RESPONSE_BYTES`).

Before the review, the formats request was a single one and for all the columns: its answer
reached the 16 MiB cap on its own long before the values, and a sheet that main loads stopped
loading (see "Changes from the review", serious one 3). Now:

- **`prettyPrint=false` in all requests.** The provider answers with indentation and line breaks
  unless asked not to (a common parameter of the discovery document, true
  by default). Measured against the simulator, which now does the same, with the ordinary sheet: the
  values drop from 149.8 to 69.7 bytes per row, and the formats request from before the review,
  from 1,147 to 305.
- **Only the columns with some number** (section 2).
- **By chunks of rows, if needed.** The first chunk is calculated from the most that
  each row can weigh; the following ones, from what the rows of the previous one really weighed, aiming at 8 MiB
  per answer (half the cap). If a chunk even so does not fit in the cap of an answer, it is
  split in two and asked for again; a single row that does not fit is `limit_exceeded`. Each chunk brings
  its values and is compared the same way, so a change between two chunks is detected and everything is repeated.

**How many rows it loads, measured against the simulator** (which puts in indentation by default, like the
provider; default budget of 200 MB, `UPLOAD_MAX_MB`). "Ordinary" is an orders sheet
of 10 columns with four of dates or with a format; "all dates", four date columns;
"sparse", 30 columns with a currency format and almost all empty; "plain", three columns without a format.

| Sheet     | main    | The PR before the review | With the review | Read per row (main → review) |
| --------- | ------- | ------------------------ | --------------- | ---------------------------- |
| Ordinary  | 94,383  | 14,624                   | 240,681         | 178 → 622 bytes              |
| All dates | 182,235 | 19,922                   | 491,144         | 92 → 407 bytes               |
| Sparse    | 53,240  | 2,981                    | 110,879         | 315 → 1,804 bytes            |
| Plain     | 337,743 | 128,935                  | 899,534         | 50 → 124 bytes               |

With the default budget the review loads more than main in all four, because the values
go without indentation and the cells no longer have to fit in one answer. What does cost more is what is
read: between 2.5 and 5.7 times what main reads per row. That is why, **with a small budget the
review loads less than main**: with `UPLOAD_MAX_MB=16`, main loads the ordinary sheet up to about
90,000 rows and the review up to about 25,700. It happens when the budget is less than 16 MiB times
that proportion (from 42 to 96 MB depending on the sheet); it stays as an issue (see "For the tasks that follow").
The figures are the simulator's: its indentation is that of `JSON.stringify` with two spaces, and that of the
real provider may weigh differently.

A sheet at the limit makes up to about 24 cell requests (200 MB in chunks of 8 MiB). The
provider's public quota is 60 reads per minute per user; a 429 is waited out and retried
as in any request.

## The range the person writes

The corner from which the cells are asked for comes from the range. So that it does not depend on how the
provider reads a range written backwards, the range **is put in order before asking for anything** (`D10:A1` is asked for
as `A1:D10`, `20:3` as `3:20`, `D5:B` as `B5:D`), and one that cannot be located is rejected
as `configuration` without reaching the provider: a row zero, or a first side without a row with a
second with a row (`A:D5`, which can be either `A1:D5` or `A5:D`). Besides, since each cell asked for
is compared with the values reading, a badly calculated corner would no longer give a misplaced date
but an error.

## What changes in what is already loaded

- On refresh, a table keeps its types (ADR 0091). A column that was left `text` with
  `04/03/2031` now brings `2031-03-04`: it does not fail, but the visible datum changes, and a query that
  split that text breaks. A `date` column from before stays the same. To get `date` one has to
  "Change and load again".
- A header that is a date gives its name in ISO (`2031-03-04`, before `04/03/2031`): on
  refresh, that column changes name.
- A saved resource with a range that is no longer valid (`A:D5`) fails on refresh with `configuration`,
  and is corrected by writing the whole range.
- Today there are no installations with users, so no conversion is needed: no saved
  document changes, nor the connection version.
- In a **mixed** column (dates with text, with numbers, or `DATE` with `DATE_TIME`) the type
  is still text, as today. The only thing that changes is what is seen: the date cell arrives as
  `2031-03-04` and not as `04/03/2031`.

## What is assumed and what happens if it fails

None of this could be checked against the real provider: it goes to the check with the spreadsheet
of another change. In no case is what happens a changed datum.

- **That a date written in a cell with automatic format brings a date `effectiveFormat`.** If
  the provider did not bring it, the column arrives as a serial number (`integer` or `decimal`): nothing
  is lost or corrupted, and it is plain to see.
- **That `SERIAL_NUMBER` holds with `UNFORMATTED_VALUE`.** The documentation says so (the guide:
  "when you call `spreadsheets.values.get` with `valueRenderOption` set to `UNFORMATTED_VALUE`…
  `SERIAL_NUMBER` (the default) returns them as decimal serial numbers"). If it were not so, the
  dates would arrive as text and the column would be `text`, as before.
- **That the two requests write a cell's value the same way**: the same number, the same text and
  the same yes or no. They are compared already parsed, not as answer text, so it does not matter how
  each one writes a character. If the provider wrote them differently (a number with fewer
  digits in one), the sheet would never load: three attempts and `unavailable`, with the warning in the
  log (which says the cell and the kind of value on each side). It is a visible error, not a bad
  datum.
- **That a zero, a `FALSE` and an empty text come written in `effectiveValue`.** The
  documentation says that with no field the cell has no data. If the provider omitted a zero,
  a sheet with a zero would not load (`unavailable`).
- **That a formula error arrives as text in the values reading and as `errorValue` in the
  cells one.** The first was seen in another change; the second is said by the documentation. If not, a sheet
  with an error in a column with numbers does not load (`unavailable`).
- **That the answer brings one block per range, with its corner.** The documentation of
  `Sheet.data` says so. If not, `unavailable`.
- **That with `ranges` only the requested sheet comes, with the size of its grid.** The
  reference of `spreadsheets.get` and that of `GridProperties` say so. If all the sheets came, or
  none, or without the size, no sheet would load (`unavailable`): it is seen on the first load.
- **That inserting or deleting a row or a column always changes that size.** It is what it measures. If
  not, the case of shifted identical rows remains, which is that of the dated exception.
- **That `prettyPrint=false` is respected.** If not, the answers weigh more: the chunks split
  on their own and what is read goes up. It does not corrupt.
- **That the values of an already ordered range start at its first cell.** If not, the cells
  asked for do not bring the values of the reading and `unavailable` comes out.
- **That the simulator shows the dates like the real spreadsheet.** It was written from the
  public documentation. `es_ES` (`04/03/2031`) was seen by the real spreadsheet; `en_US` comes from the
  examples of the documentation (`9/26/2008`, `3:59:00 PM`, `9/26/08 15:59:00`); `de_DE`
  (`04.03.2031`) is that region's language and was not checked. It does not matter for the correctness of the
  connector (which does not read the text of the date), only for the test to show that it used to fail.
- **A `TIME` of more than a day is a duration** (`[h]:mm`): it comes out as text, as before. It is
  assumed that the provider marks them `TIME`; if it marked them with another type, they would arrive as numbers.
  A date with time stored in a cell with a time format therefore comes out as hours since the
  epoch (`1149872:15:00`), as text.
- **A formula that changes on its own** (`NOW()`) may give another value between the two requests and force a
  retry: it is a clear error, never a bad datum.

## How it is tested

- `providers/serial-dates.test.ts`: the epoch and the examples of the documentation (2.5 is 1
  January 1900 at noon, 33.625 is 1 February at 15:00), rounding, midnight,
  durations, the years 1 and 9999, the A1 rectangle, and the range ordered or rejected.
- `dates.test.ts`, against the simulator:
  - a date column in `es_ES`, `en_US` and `de_DE` arrives as `date` with the right date
    (and the premise: the simulator displays them in three different ways);
  - date with time (with three different zones, the same), time, `DATE` with a time, duration, out of
    range, currency, percentage and scientific;
  - mixed columns, and a date or a number in row 5,001 (not a sample);
  - **2 requests** without numbers (the size and the values) and **3** with numbers, with dates or
    without them, in that order; the cells even if the types come corrected; only the columns with numbers, one range per stretch, and the stretches that
    are joined; the range ordered and the one rejected; the mask, `prettyPrint=false`, the permission and zero
    writes;
  - the spreadsheet that changes: a cell that changes once (the second attempt loads), a row
    inserted before the cells, **a change that is undone** (a row deleted and put back), **a
    column inserted on the left**, a row inserted with the only date in the last row, a
    text, a checkbox or an empty cell that change, a change of format only, a formula
    error, and a cell that changes on each reading (three attempts, `unavailable`, and the log
    without values);
  - what it weighs: what is read adds up the values and the cells (one byte less is `limit_exceeded`), without
    indentation it weighs less than half, the proportion of the ordinary sheet, a sheet of 60,000 rows
    that is asked for by chunks and loads whole, a change between two chunks, and a chunk that does not fit and is
    split;
  - the log: it says the attempt and what the change was noticed in (the size, or the cell and the kind of
    value on each side), and never a value or an error's message;
  - the grid size: a row inserted between the values reading and the cells
    request, between the size request and the values, and between two chunks, always in a block of
    identical rows with different formats; a row deleted and a column inserted; and the
    dated exception (a row moved between two chunks: it comes out repeated or is missing);
  - malformed cell answers (twenty shapes: `unavailable` without retry), those that are not
    the sheet of the reading (six: retry and `unavailable`), the provider that does not bring the
    grid size (four shapes: `unavailable` without reading anything) and the provider's
    errors when asking for the size or the cells.
- Each rule was tested by breaking it on purpose (see "Changes from the review").
- The conformance suite and the walk `planilla.spec.ts`, unchanged.

## For the tasks that follow

- **Measure against the real spreadsheet:** how much the cells weigh against the values with and
  without indentation, that an automatic date brings its format, how a duration is marked, and what is in "What
  is assumed": that the two requests write a number the same way, that a zero comes written, how an
  error arrives, one block per range and what the provider does with a range written backwards.
- **The dated exception** (section 4): moving identical rows with different formats between two
  chunks. Its issue stays open until there is a way to know that the spreadsheet changed.
- **With a small budget the review loads less than main** (section 5). What is read can be
  lowered by comparing only what is needed, or by raising the default budget of a spreadsheet; it goes to
  an issue.
- **Discarded attempts count in the budget.** A sheet that takes up more than half of the
  budget and changes once while being read gives `limit_exceeded` instead of loading on the second
  attempt.
- **If the instant** of a date with time were wanted, the zone is in `properties.timeZone` and
  a rule is missing for the hours that do not exist or repeat.
- **Another spreadsheet provider:** its adapter delivers the dates as ISO text, the same as this one,
  and meets the same condition: no value with another's format.

## Changes from the review

Own review (2026-11-23), in another session and from scratch, with Fable 5.2 and high
effort. It did not pass without serious ones: four, all four fixed in the review PR, each with
tests that fail without its fix. The first three touched decision (b): they were taken to the
orchestrator, who replaced it with section 4 and asked for section 5.

**Serious one 1 (of the phase): with numbers and without date cells, a date came out as its number.**

- **What happened.** The path of 2 requests (values and formats, without a second reading) rested on
  "without date cells nothing is converted, the race cannot corrupt". But if between the
  two requests the cells shifted, the date formats stopped falling on the numbers, no
  date was seen, and the reading ended there, without a warning.
- **Reproduced.** Sheet `cliente, fecha`: a column inserted on the left just before the
  formats request. `fecha` arrived as `47911`: `integer` in a new load, `"47911"`
  silently if the saved column was `text`, and an error if it was `date`. The same with a row
  inserted above when the only date was in the last row. A single change was enough.
- **Tests.** "una columna insertada a la izquierda antes de las celdas no deja una fecha como su
  número" and "una fila insertada arriba, con la única fecha en la última fila, tampoco".

**Serious one 2 (of the phase): a change that is undone left a number as a date.**

- **What happened.** The second values reading compared values with values. A change that is
  undone within the window (deleting a row and putting it back, inserting and undoing) leaves the two
  readings equal with the formats read in between shifted.
- **Reproduced.** A row deleted before the formats request and put back before the second
  reading: a `500` came out as `1901-05-14` and a date as `47912`, without a warning and without a retry.
- **Test.** "un cambio que se deshace (una fila borrada y repuesta) no deja un valor con el
  formato de otro": now each attempt sees that the cells do not bring the values of the reading.

**The fix for serious ones 1 and 2** is section 4: the format arrives together with the value of its cell and
is only used if that value is the reading's. While writing it a corner appeared that the comparison
of values does not close: a row inserted between two requests in a block of identical rows with
different formats. The orchestrator decided to close it with the grid size, asked for before
the values and in each cell request, and to leave as a dated exception what not even that sees
(moving identical rows between two chunks).

**Serious one 3 (of maintenance): a sheet that main loads stopped loading.**

- **What happened.** The formats request was a single one, for all the columns and with indentation: its
  answer reached the 16 MiB cap per answer on its own, even with budget to spare. The PR
  described it as "a sheet that barely fits today", with a fixed proportion of 4.4 times.
- **Measured.** The proportion depended on the sheet: 4.4 in the ordinary one, 8.6 with all dates and 17 in
  a sparse sheet with formatted columns (without indentation). With 60,000 rows of the ordinary sheet, main's
  adapter loaded and the PR's gave `limit_exceeded`. With indentation, like the provider, the
  table of section 5: from 94,383 rows to 14,624 in the ordinary one, and from 53,240 to 2,981 in the sparse one.
- **The fix.** Section 5: without indentation, only columns with numbers and by chunks. With the
  default budget it loads more than main in the four sheets measured.
- **Tests.** "una hoja cuyas celdas no caben en una respuesta se pide por trozos de filas, y
  carga entera", "si un trozo pesa más de lo calculado y no cabe, se parte en dos y carga igual" and
  "las celdas se piden solo de las columnas que traen algún número".
- **What is left.** With a small budget it loads less than main: it goes to an issue.

**Serious one 4 (of the phase, without being able to check it against the provider): the corner of a range written
backwards.**

- **What happened.** The corner from which the formats were asked for came from the first side of the range
  just as the person wrote it, and the block check compared it with that same calculation.
  With `D10:A1`, if the provider puts the range in order, the values arrive from `A1` and the formats were
  asked for from `D10`: a number would be read as a date without a warning. The assumption was not in "What is
  assumed". It could not be checked what the real provider does; the simulator returns nothing with
  a backwards range.
- **The fix.** "The range the person writes", above: the range is put in order before
  asking, and one that cannot be located is rejected. And since section 4, a badly calculated corner
  would give an error and not a misplaced date.
- **Tests.** "un rango escrito al revés se pide ordenado" and "un rango que no se puede ubicar se
  rechaza sin pedir nada al proveedor" (`dates.test.ts`), and those of `canonicalRange`
  (`serial-dates.test.ts`).

**What was run and did not fail.**

- The serial number conversion against Postgres: 20,039 instants from year 1 to 9999
  (`timestamp '1899-12-30'` plus the days and the milliseconds), without any difference. Edges: 29
  February 1900 does not exist (60 is 28 February and 61 is 1 March), a negative number with
  a fraction follows the timeline (`-1,25` is 28 December 1899 at 18:00), and outside
  the years 1 to 9999 the number remains.
- The gate on the PR without declarations flagged exactly what the PR declared (the conformance
  suite, five tests of `connector.test.ts` and the two renamed ones), with its same figures.
- With the review, the gate flags more of main's tests of `connector.test.ts`: all those that
  read a sheet, because main's simulator does not answer the grid size request. The
  per-file declaration covers them all, so it was separated by hand: main's tests of
  `connector.test.ts` and `conformance.test.ts`, run against the code and the simulator of the
  review, pass 93 of 96; the three that fail are those that changed on purpose (two looked at the
  last request and one pinned down the reading's parameters).
- Three rules of the PR broken on purpose gave the number of red tests the PR said (without a
  second reading, 5; without checking the corner, 2; always reading it, 4).
- Secrets and permission: the cells request uses the same read-only token, goes by `GET`, and its
  errors repeat nothing from the provider.

**Each new rule, broken on purpose, went red** (37 rules; red tests in parentheses, of
the 200 of `dates.test.ts`, `connector.test.ts` and `serial-dates.test.ts`):

- The comparison: not comparing numbers (8), texts (1), checkboxes (1) or empty cells
  (1); not accepting an error as text (2); not comparing anything (12); comparing only the cells with
  a date format (9); the formats shifted one row (37).
- The attempts and the log: a single attempt (19); going on with whatever there is without reading again (10);
  the value of the cell in the log (2).
- What it weighs: not counting the cells in the budget (4) or the chunk that did not fit (1); asking for
  the values (3) or the cells (4) with indentation; asking for all the columns (2); not joining the stretches
  (1); not asking by chunks (3); not splitting the chunk that does not fit (1); a wider mask (1).
- The shape of the answer: not looking at the corner of the block (2); not counting the blocks (1); accepting
  a repeated block (1), more rows (1) or more cells (1) than asked for, or a corner that is not
  a number (1).
- The grid size: not looking at it (5); taking it from the first cells request and not from before
  the values (4); accepting that it does not come (4) or that two sheets come (2); asking for it after the
  values (11) or with indentation (1).
- The range: without ordering (6); a row zero (2) and `A:D5` (2) accepted.

Two did not go red the first time (the empty cells and the chunk that did not fit): their tests were added
and all were repeated against the final code. With the PR's adapter before the review, 52 of
the 90 tests of `dates.test.ts` fail, among them those of serious ones 1, 2 and 4 and those of the grid
size.

**Minor ones, not fixed here** (they go to an issue):

- A time less than half a millisecond from 24:00 comes out `24:00:00` and is inferred `time`; a
  duration of exactly 24 hours, the same.
- A date with time in a cell with a time format comes out as hours since the epoch
  (`1149872:15:00`), as text. Asking for the format pattern would let a time be told from a
  duration.
- A day outside the years 1 to 9999 arrives as the number and not as null, which is what the
  other connectors do (ADR 0022). It is a decision of the PR, marked as a proposal.
- The provider's convention for a negative serial number with a fraction is not in its
  documentation: the timeline is followed.
- Discarded attempts count in the budget (see "For the tasks that follow").
- The simulator does not model merged cells, hidden rows or named ranges: the adapter does not
  treat them differently, and the cell by cell comparison gives an error if they did not fit.
- A sheet without any number now makes 2 requests and not 1: the grid size is asked for before
  knowing whether there are numbers. Asking for it only when the cells are needed would force reading the values
  twice in sheets with numbers, which are most of them.
- The PR's log counted "four" tests of main changed and its declaration "5": both
  figures were true (four edited, five that fail with main's simulator), but they lent
  themselves to confusion.
