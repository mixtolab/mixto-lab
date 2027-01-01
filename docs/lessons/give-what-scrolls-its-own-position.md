# Give what scrolls its own position, or what is only heard widens the screen

Date: 2026-12-31

**What happened.** On a phone, choosing a chart in the page editor made the screen 583 px wide instead
of 390. The bar at the bottom ended up 400 px below the edge, where nobody could touch it.

**Cause.** The line over the page scrolls sideways (`overflow-x: auto`), and inside it there are labels that
are only heard (`sr-only`, which is `position: absolute`). What is absolute is cut by the closest
ancestor with a position, not by the one that scrolls: without one, each label stayed where it would be
if nothing scrolled, and the whole page grew to reach it. Nothing was seen out of place, because those
labels are not seen.

**Since then.** Whatever scrolls and holds something that is only heard is also `relative`. The three
parts of the page editor that scroll were corrected.

**Guarded by.** `apps/web/e2e/chart-panel-telefono.spec.ts`, which measures the width of the page with a
chart chosen, its data open and its settings open.
