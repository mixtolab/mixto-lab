# Let what is clicked finish its click

Date: 2027-01-02

**What happened.** While a page was being built, the first click on «No comparison» did nothing, and neither did one on any
other control whose options are side by side. The second click did work. On the published page there was no failure.

**Cause.** The editor listened to the same click to choose the widget, and drew it again at once. A radio is ticked by the
browser before the click is told, and it is known that it changed by comparing with what it was. Drawn again halfway, it went
back to what it was, and nobody saw a change. It had come in two hours before, with the fix that lets a filter be
chosen with the mouse, and that fix was tried only on lists that open, which are buttons and do not have a state of their own.

**Since then.** What listens to the click of something that is not its own acts when that click is over. And what changes how
widgets are clicked is tried on one of each kind: one that opens, one with its options side by side and one that is typed in.

**Guarded by.** `apps/web/e2e/gallery-filters.spec.ts` («the comparison control changes what the figure is compared with»),
that fails with the old mistake.
