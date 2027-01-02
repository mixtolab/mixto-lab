# Give what goes inside a row the height of the row, not one of its own

Date: 2027-01-02

**What happened.** When the theme lowered the row of a table from 44 to 28 px, the tables whose rows can be
chosen kept rows of 32.5 and 33. With 100,000 rows, the one that was due was no longer under the heading
when scrolling, and the last one in sight came out cut. The same happened with a name with its tile or its
person, and the «tight» rows, of 32 px, became taller than the usual ones.

**Cause.** The window of rows counts how many there are by the height the theme says. The checkbox asked for 32
px, the tile for 28 and the «tight» row for 32: written when the row was 44, they fit and nobody noticed
that they did not depend on it. What is taller than its row stretches it, without an error.

**Since then.** The checkbox and the mark of a name take at most what the row has, and the «tight» row is a
step under the one of the theme. Every way to draw a column was measured in the three looks and in the three
heights. What goes inside a row takes its height from `--mx-table-row-height`.

**Guarded by.** `apps/web/e2e/compact-table.spec.ts`, that measures the rows with a checkbox and a mark in
every look and height, and `apps/web/e2e/tablas.spec.ts`, that caught it.
