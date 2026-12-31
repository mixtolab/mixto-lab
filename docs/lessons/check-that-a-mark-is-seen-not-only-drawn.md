# Check that a mark can be seen, not only that it was drawn

Date: 2026-12-30

**What happened.** A bar chart of 120 days in a card 402 px wide opened empty: its axes and no bar. No
test failed, because the 120 bars were in the drawing.

**Cause.** The air between bars was a border of the background color, 1 px wide, and a border is
painted over the bar. Each bar was 0.9 px wide, so its own border covered it. Counting pixels, none
had the color of the series.

**Since then.** The air is laid out by making the bar smaller, never under a pixel, and nothing is
painted over a mark to separate it. Whatever has a size is tried with many categories in a narrow card,
in light and dark, and the test measures what is left to see. It was looked for in bars that stand, lie
and are stacked. The other marks were not reviewed for it.

**Guarded by.** `packages/charts/src/bars.test.ts`, "120 days in 402 px are seen".
