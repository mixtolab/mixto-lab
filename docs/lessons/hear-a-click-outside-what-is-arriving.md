# Hear a click outside what is still arriving

Date: 2027-01-01

**What happened.** A click on a cell of the new heat map did nothing during the first moments of the page: the
variable of the page stayed as it was. It was found before publishing it, by the walk that clicks as soon as the
map is there.

**Cause.** The map listened on the same element that the entrance uncovers from left to right (`data-enter`).
What is still cut by its `clip-path` is not drawn, and the browser does not give it the clicks either: they go to
what is behind.

**Since then.** What listens goes on the element around the one that arrives, which is whole from the start. The
strip of the parts of a bar chart (`packages/widget-bar-chart/src/parts.tsx`) still listens inside; the same is
chosen in the list under it, which is not cut.

**Guarded by.** The walks of `apps/web/e2e/composicion.ts`, which click on a cell right after it appears, and
`packages/widget-heatmap/src/component.test.tsx`.
