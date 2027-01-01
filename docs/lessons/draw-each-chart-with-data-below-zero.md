# Draw each chart with data below zero, averages and a first row that matters

Date: 2027-01-01

**What happened.** The heat map painted the largest loss as the palest cell, put the first row of the data at
the bottom, wrote the ends of its scale with every decimal of a percentage and, on pointing at a cell, did
not say its row. The figures written in the cells disappeared when the entrance ended.

**Cause.** It had only been looked at with sums of positive amounts, without figures in its cells, and its tests
read what was handed to the chart library and not what was seen. The library counts the rows of an axis from
the bottom, and the layer that brings the parts in did not give back what was written on them.

**Since then.** The map is drawn on the page, and looked at with sums, averages, amounts on both sides of zero
and missing days, in both modes and on a phone. The shared layer still has the problem of the cells for its own
sample chart, which writes no figures.

**Guarded by.** `packages/widget-heatmap/src/component.test.tsx`, `color.test.ts` and `read.test.ts`, which read
the page that results.
