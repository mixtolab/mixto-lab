# Give a part the room that is left, not a share of the screen chosen by eye

Date: 2027-01-02

**What happened.** In a window of 945 pixels, the rows of a table ended 70 pixels before the bar below them, cut through a row,
with nothing in between. In a wide window they reached the end.

**Cause.** Without room for the three parts of the workbench, the height of the rows was written by hand: 70 % of the screen in
the editor of a table, and the screen less 224 pixels where data is brought. It was right only for the height of what goes above
them in the window where it was chosen.

**Since then.** Each part between the screen and the rows grows (`fills`, in `workbench.tsx`), and the rows take what is left. The
least they have is the height of a few rows, which is theirs, and not a share of the screen either: kept as the least, that 70 % still put
the last 15 pixels of the rows under the bar of a short phone.

**Guarded by.** `apps/web/e2e/calculated-column.spec.ts`, which measures in nine sizes of window what is left between the rows and
the bar: it has to be nothing.
