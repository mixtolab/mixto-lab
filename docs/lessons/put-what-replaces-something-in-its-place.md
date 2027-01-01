# Put what replaces something in its place, not over it

Date: 2026-12-31

**What happened.** A chart that waits to be chosen, because reading its data costs, showed its notice and, at
the same time, the error of the chart below: two texts one over the other, and a button to try again.

**Cause.** The notice was laid over the cell and the cell went on drawing what it had. What is below goes over
as soon as it has a position of its own, and a screen reader reads both always.

**Since then.** Whoever edits a page hands the cell what is seen `instead`, and the cell does not draw the rest.

**Guarded by.** `apps/web/src/components/viewer/widget-cell.test.tsx` and `apps/web/e2e/any-column.spec.ts`.
