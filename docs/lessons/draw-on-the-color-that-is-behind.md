# Draw a piece on the color that is behind it, not on that of the page

Date: 2026-12-31

**What happened.** In the dark theme, a small chart inside a panel was in a rectangle of another color.

**Cause.** A chart without a card said that behind it was the page, whatever held it. On the page it is
right, and in the light theme both colors are the same: neither the tests nor a look at the light theme
showed it.

**Since then.** What holds a chart says its color, and a chart without a card takes that one. A new place
for a chart is also looked at in the dark theme.

**Guarded by.** `apps/web/src/components/viewer/widget-cell.test.tsx`, «una celda que no pinta nada va
sobre lo que tiene detrás».
