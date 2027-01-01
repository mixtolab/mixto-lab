# Stop the submit of a window at the window

Date: 2027-01-01

**What happened.** A measure of a page was proposed for everybody from its card. The request was sent, and the card
closed by itself and took the window with it: whoever proposed it never read that it had been sent.

**Cause.** The window is drawn apart in the document, but in React its events go up to what it is opened from. The card
of the measure is a form, so the submit of the window was also its own, and it saved and closed.

**Since then.** The form of a window that can be opened from inside another form stops its submit there. The other
windows of the app with a form were looked at: none is opened from inside another one.

**Guarded by.** `apps/web/e2e/data-requests.spec.ts`, which proposes a measure and looks for the card it was opened from.
