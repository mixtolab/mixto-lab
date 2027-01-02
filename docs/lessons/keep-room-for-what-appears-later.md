# What appears on touching something has its room kept before

Date: 2027-01-02

**What happened.** In a compact table with its air closed, the arrow that says by which column the rows go was cut in half beside the
names of the rows.

**Cause.** The arrow is drawn in the air before the name of its column. The widths were shared by what a column says, and the arrow was
not there: with the air closed it was 5 px over the next column. Beside another figure it was only close to it. Beside the names of the
rows, which stay in sight over the rest, it was under them.

**Since then.** The room of the arrow is counted in every column that can have it, whether the rows go by it or not, so that sorting
moves nothing.

**Guarded by.** `packages/widget-table/src/fit.test.ts`, at eight widths.
