# Keep room for what the chart library places on its own

Date: 2026-12-31

**What happened.** A chart with the library legend and without a grid of its own drew the legend over
the series and the names of the axis.

**Cause.** The layer narrowed the library's factory margins so the drawing filled its cell. The legend
had been relying on the room of those margins, and the library places it without asking the grid.

**Since then.** The layer measures the legend and moves the grid before it is laid out (ADR 0351). The
other piece the library places over a chart, the visual map, was not changed here.

**Guarded by.** `packages/charts/src/legend-room.test.ts`, «stays under the drawing».
