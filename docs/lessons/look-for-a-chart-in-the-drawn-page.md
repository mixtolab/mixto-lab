# Look for a chart of the editor in the drawn page, not in the whole screen

Date: 2027-01-01

**What happened.** A walk that had passed in its own pull request failed in the next one, which did not touch what it
walks: it asked for the region «Venta por tienda» and found two. Repeated here with the same code, it failed one time in
four.

**Cause.** A name that is asked for without `exact` also matches what contains it. The bar over the drawn page is a region called
«Lo que muestra Venta por tienda» while that chart is chosen. The walk passed only when it looked before the bar was
there.

**Since then.** In the editor a chart is looked for inside `drawnPage(page)`, as the other walks already did. The walks that ask
for a region by part of its name were read one by one: another one of `chart-panel.spec.ts` had the same fault and was changed
too. In the published page there is no such bar, and nothing changes there.

**Guarded by.** Nothing yet: the same line is right in the published page and wrong in the editor, and the text of a
walk does not say which of the two is open.
