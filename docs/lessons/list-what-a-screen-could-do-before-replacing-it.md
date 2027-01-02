# List what a screen could do before replacing it

Date: 2026-12-31

**What happened.** The place that took over from the list of tables searched by their name and columns.
The old one also searched in the description and in the text of the query, and for a while that was lost.

It happened again on 2027-01-02. The donut stopped being drawn on a canvas, and the canvas told a screen
reader every figure. The new one leaves that to its table, and without the table only the total was heard:
the parts were a picture, and the keyboard did not reach them. And a walk of the gallery still looked for
the canvas: it was found in the full run and not before.

**Cause.** The new screen was drawn from what is seen in it. What the old one did without showing it was
only written in its walk and in the label of its search box.

**Since then.** Before a screen is replaced, its walks are read and each thing they do is found a place in
the new one, or is said to be gone. A walk is not cut down to what the new screen does.

A drawing that is replaced is also listened to, and gone over with the keyboard, in each of its forms: with
and without its list. And the walks that open it are looked for by what they ask for (`figure`, `canvas`)
and not only by its name.

**Guarded by.** `apps/web/e2e/datasets.spec.ts`, which still searches by the text of the query, and "finds a
table by its description or its query, and says so" in `apps/web/src/lib/data-place/blocks.test.ts`. Of the donut, "without its
list each part is heard and chosen in the hoop itself" in `packages/widget-donut/src/component.test.tsx`.
