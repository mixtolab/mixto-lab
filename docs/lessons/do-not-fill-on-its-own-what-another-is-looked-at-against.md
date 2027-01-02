# Do not fill on its own the slot that says what another is looked at against

Date: 2027-01-02

**What happened.** A widget that tells what happened, added from the gallery over a dataset with one figure and no
goal, said that everybody «is 24 for 24» with 100.0 %. Nobody had set a goal.

**Cause.** The gallery fills each required slot with the first figure that fits, and when none is left it repeats the
first one. In the slot of the goal that was the same figure it was the goal of, so every one of them reached it every
time. The chart that starts by dragging a field already knew not to guess a goal (`goalOf`); the two functions the
gallery asks, one for datasets and one for models, did not. The button that adds a goal proposed that same figure too.

**Since then.** What proposes a field says «none» for a slot with `goalOf`, in `nextPick` and in `nextModelField`, so
everything that asks them gets the same answer, and the gallery shows the list for the person to choose. The comparison
measures of a table go by the same rule. A widget that can be looked at without a goal leaves its slot optional.

**Guarded by.** `apps/web/src/lib/page-editor/page-editor.test.ts` and `own-columns.test.ts`, which goes over every
installed type with data of several subjects.
