# Look for an empty text before reading a number from it

Date: 2027-01-01

**What happened.** A cell of a workbook that said it held a shared text, with an empty index, showed
the first text of the workbook. The load succeeded, with a value that was not in that cell.

**Cause.** `Number("")` and `Number("  ")` are `0`, so the empty index passed the check for a whole
number and pointed to the first shared text.

**Since then.** The reader looks for an empty index first, and gives an empty cell, like any cell
without a value. That also holds for a cell without `<v>`, which was rejected as a damaged workbook.
The other numbers the workbook reader takes from attributes (the row, the style and the number
format) were read too: for each, `0` is what an empty one already means.

**Guarded by.** `packages/source-kit/src/workbook.test.ts`, that fails with the old mistake.
