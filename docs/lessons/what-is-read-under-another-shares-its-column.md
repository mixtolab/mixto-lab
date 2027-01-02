# What is read one under the other gets its place from the column, and not from each cell

Date: 2027-01-02

**What happened.** In a table with a bar and a change beside each figure, the figures of a column did not go one under the other: the one
beside «-100.0%» ended 39 px before those beside «+4.3%», and the total 136 px after them.

**Cause.** The figure, its bar and its change were in one cell aligned to the right, so each row shared its room by how long its own
change was. The compact look already had a cell for each. The other two looks did not get it, and their tests read what a cell says and
not where.

**Since then.** A compared figure and its change have a cell each in every look, in the rows, the groups and the total, and a total leaves
the room of the bar. The browser gives each column the width of the longest it has: no width is written.

**Guarded by.** `apps/web/e2e/compact-table.spec.ts`, which measures where each part is drawn with changes of every length, and
`packages/widget-table/src/component.test.tsx`.
