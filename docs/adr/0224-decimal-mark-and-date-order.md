# 0224. The decimal mark and the date order of a file are not assumed

Phase and task: F1b

Date: 2026-12-26. Status: accepted. It follows the rule of not fixing in the code how
data is written (ADR 0229).

## Context

A text file or a JSON was read with a decimal point (or comma, if chosen), without a thousands
separator and with dates only `AAAA-MM-DD`. A file with `1.234.567` or `26/12/2026` stayed as text.
The file almost always brings what is needed to know how it is written.

## Decision

- The decimal mark adds **Automatic**, which becomes the default value. With point or comma
  chosen, the other mark separates thousands (exact groups of three, without a leading zero).
- New option **Date order**: automatic (by default), day-month-year or month-day-year.
  `31/12/2026` is read with `/`, `-` or `.`, a four-digit year, with an optional time. `AAAA-MM-DD` is read
  always. A two-digit year is still text.
- In automatic the evidence comes from the values: first those of the column (`12,5` can only be
  a comma; `26/12/2026` can only be day first) and, if it is not enough, those of the other columns
  of the same file, because a file writes everything the same.
- For the other columns, a mark counts only if the column shows it acting as a decimal
  (`12,5`, `1.101,5`). One that only groups by three (`1.101.001`, `192.168.100.200`: an account or
  an address) is read as a number, but does not say how the others write: because of one of those, a rate
  `1.125` was read one thousand one hundred and twenty-five without warning.
- **If nothing says it, or the file contradicts itself, the column stays as text.** The country
  of the workspace or the language of whoever uploads is not used: a file can come from anywhere. If someone
  chooses a numeric or date type for that column, the load fails and says what to choose.
- Excel and the online spreadsheet deliver their numbers with a point and without thousands, and so they are read.
  JSON numbers without quotes, too.
- What was saved with a chosen mark keeps it. The file connectors (version 4) and remote file
  one (version 3) raise their saved version; there is nothing to convert.

## What it costs

With the mark or the order in automatic, reading a file with the types already chosen is again two
passes when there are number or date columns: the values have to be seen before delivering the
first row. With a remote file it is two downloads. Choosing the mark and the order leaves it at one.

## What is assumed

- **A file writes all its numbers and dates the same way.** If not, an ambiguous column
  is read like the other. It is seen in the preview before loading, and it is fixed by choosing the mark.
- **A code written as groups of three (`1.234.567`) is read as a number**, as already happens with
  `1234567`. The value is not lost in the file: the text type is chosen on that column.
- With a point chosen, `1,234` is now the number 1234; before it stayed as text. A column that was already
  loaded as text stays so, because its type was chosen.
