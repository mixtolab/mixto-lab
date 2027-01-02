# Two ways to choose the same are one value

Date: 2027-01-02

**What happened.** Touching a chain in a table filtered the page by it, and the filter of chains above went on saying «all».
Choosing another one there left the page empty. Each of the two worked, and each had its tests.

**Cause.** The table wrote a variable of its own, because it was built and tried on pages without a filter of the same. When it was
decided, that the page could already have one was left out with a reason, and nobody wrote what would be seen then.

**Since then.** What can be chosen in two places of a page is kept in one. And what lets something be chosen is tried on a page
that already has another way to choose it: using one and looking at the other, and then using both.

**Guarded by.** `apps/web/src/lib/page-editor/touched-row.test.ts` («ADR 0473») and `apps/web/e2e/touch-a-row.spec.ts`
(«touching a row chooses in the filter the page already has»).
