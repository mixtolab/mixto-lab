# What a widget reads, somebody has to ask for

Date: 2027-01-02

**What happened.** In a table over a model, the row of totals said one figure and left the others empty: those of a
snapshot, a ratio and a distinct count. A row of figures on the same page, with the same measures, did say them.

**Cause.** The table read the total that the source gives (`data.wholes.totals`), and its tests gave it one made by hand.
But no version of the table declared that it needed it, so the server never asked for it.

**Since then.** The table declares it. What a widget reads of its data is tried from its declaration, with what the server
would ask for, and not only with data made by hand. The donut, the treemap and the 100 % bars already declared theirs.

**Guarded by.** `apps/web/src/server/table-totals.test.ts`, with a snapshot, a ratio and a distinct count.
