# Wait for what only the new state has, not for something that is not empty

Date: 2027-01-01

**What happened.** A walk turned on the total of a table, moved a column and asked that the cell of its total
was not empty. It passed. In the app, «Show its total» did nothing for a table whose totals had been written
for only some of its columns.

**Cause.** The cell was not empty before the change either: it held the total of the column that was there. The
check was met before anything happened, so it could not see that nothing did. Behind it, the editor took
totals with fewer figures than the table for totals that somebody had written on purpose, and left them.

**Since then.** A walk waits for something the previous state did not have: the new order of the columns and the
three figures, each one in its place. Totals with fewer figures are completed, and those with another filter or
another calculation are left alone. The other walks of the panels were looked through for checks of the same kind.

**Guarded by.** `apps/web/e2e/table-panel.spec.ts` and `apps/web/src/lib/page-editor/option-shapes.test.ts`, that
fail with the totals left as they were.
