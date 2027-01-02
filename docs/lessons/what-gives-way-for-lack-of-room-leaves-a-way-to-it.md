# What gives way for lack of room leaves a way to it

Date: 2027-01-02

**What happened.** On a phone, a scatter of six rows lost its whole list. It said that 2 went out of the usual, and
there was no way to see, or to look for, the other 41. Its walkthrough had passed the day before.

**Cause.** The list gave way to the drawing down to nothing, which was never seen because the rows of a page were
taller. Rows went from 100 to 64 px (ADR 0410), six of them from 680 to 464, and a branch that was not touched was the
one that showed. The height the widget asked for when it is added had been measured with the old rows too.

**Since then.** When the list does not fit, the line that says how many more there are stays, and it opens all of them.
The heights that are recommended were measured again with the rows there are now. What happened was looked at too: it
already says how many more there are. The widgets of other branches were not looked at.

**Guarded by.** `packages/widget-scatter/src/layout.test.ts`, which goes over every height, and
`apps/web/e2e/scatter-panel.spec.ts`, which opens the list on a phone.
