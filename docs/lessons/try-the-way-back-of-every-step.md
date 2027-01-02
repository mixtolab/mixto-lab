# Try the way back of every step, and the step after it

Date: 2027-01-02

**What happened.** With a gap over a map, one arrow up made the map jump over the row of figures that was over it, and the gap
was not closed. A widget that went down one step and came back up one lost the space it had over it.

**Cause.** The test of the arrows asked for it: «reaches over a space left empty», in both directions. Each step was tried alone
from a page made for it, with one press, and nobody pressed the key back or looked at what was left after two.

**Since then.** Up, a widget closes the space before it goes past another
([ADR 0454](../adr/0454-an-arrow-closes-the-space-before-it-goes-past.md)). When a step is tried, the way back is tried too: it
has to leave things as they were.

**Guarded by.** `apps/web/src/lib/page-editor/arrange.test.ts`, which goes past and comes back, and takes one step up in 400 made up
pages, and `apps/web/e2e/editor-arrange.spec.ts`.
