# Give every reason the engine knows a text before it reaches the screen

Date: 2027-01-02

**What happened.** A widget over a table with a piece of data a month, with half a month chosen above, said
«Something failed while calculating these data. Try again». Nothing had failed, and trying again said the same.

**Cause.** The engine does well in not splitting a month, and it said why: `grain_not_available`. What takes an
error to the page (`errorPart`) only knew two of the sixteen reasons of a model, and left the others without a
cause. The screen reads an error without a cause as an internal failure, which offers to try again, in every
widget. And that code is said for four different things, so one text for it would have been false in three.

**Since then.** The engine also says what its data come by when a filter splits one of its periods, and the screen
says it: «these data come by month; choose whole months». A detail the data do not have has its own text, and any
other reason of a model says who can fix it. None of them offers to try again.

**Guarded by.** `apps/web/src/server/error-part.test.ts`, that goes over all the codes of a model and fails with one
that has no cause, and `apps/web/e2e/findings-panel.spec.ts`, that reads it on the page.
