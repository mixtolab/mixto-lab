# Finish what is done before the screen says so

Date: 2026-12-31

**What happened.** A measure of a page was left for every page, its card closed, and the page was saved
right then. It said "Saved" and, a moment later, "Unsaved changes" again, without anyone having touched it:
what was saved was the page of before.

**Cause.** The card closed when the server answered, but the page only went on to the measure of the model
once everything it can use had been read again. In between, the screen said it was done and it was not. With
the computer idle that lasts an instant, so nobody saw it; a walk failed once under load, which was not
chance.

**Since then.** What the server answered is enough to go on: the page, the list and the map have the
measure of the model in the same step that closes the card (`leftInModel`, `grow`), and reading it again
only confirms it.

**Again on 2027-01-01.** Of two files brought one right after the other, the second one failed. The first had
made the place where files go; the second looked for it in the list of sources, which was still being read
again, and tried to make it once more. What was made is now remembered until the list has it.

**Guarded by.** `apps/web/e2e/page-measures.spec.ts`, "saved as soon as it is left for every page, it stays
saved", which holds that reading back, and
`apps/web/e2e/bring-tables.spec.ts`, which holds the list while the second file comes.
