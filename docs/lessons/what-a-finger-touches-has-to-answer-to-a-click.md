# What a finger touches has to answer to a click, not only to the pointer

Date: 2027-01-01

**What happened.** On a phone, touching a bar over a column looked at its rows and also chose the column,
which was not asked for. With the mouse it did only the first.

**Cause.** The bars went over the button of the header and answered when the pointer was let go, without a
click of their own. With a finger, the browser looks around the place that was touched for something that
answers to a click, and gives it the click: it was the button behind. Whoever goes over the page by ear only
sends a click, so for them the bars did nothing.

**Since then.** With a finger the bars choose on the click. The mouse still chooses when it is let go,
because several can be swept, and the click that comes after is not counted again. The walk on a phone
touches one and looks at what was chosen, not only at what is seen.

**Guarded by.** `apps/web/e2e/bring-tables-telefono.spec.ts` and `apps/web/e2e/looking-at-rows.spec.ts`.
