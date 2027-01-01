# Count as taken only the names that come out of the shape

Date: 2027-01-01

**What happened.** The sum of a column added from the gallery was named `sales_2`, which is what
people read when the column has no label. Adding the same sum from the panel named it `sales`.

**Cause.** When adding a widget, every chosen column counted as a taken name, also the column being
summed, which does not come out of the shape.

**Since then.** Only the grouping columns are taken when a widget is added. The panel, the other place
that names a new measure, already counted only what comes out of the shape.

**Guarded by.** `apps/web/src/lib/page-editor/page-editor.test.ts`, that fails with the old mistake.
