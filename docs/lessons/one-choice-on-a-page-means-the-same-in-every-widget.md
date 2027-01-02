# One choice on a page means the same in every widget, also in those that work differently

Date: 2027-01-02

**What happened.** With «Comparable» chosen at the top of a page, the row of figures showed the sales of 157 stores and
the heatmap by hour, beside it, those of all of them. 84 cells of 84 were different from the source asked about the same
stores. Every test of the sets passed.

**Cause.** Who is comparable depends on a second period, and each widget took it from its own comparison. A heatmap has none,
so for it everybody was comparable. The tests asked one question at a time and always with a comparison.

**Since then.** A widget says in which other period its sets are looked at, apart from what it is compared with, and the
editor writes the one of the page ([ADR 0467](../adr/0467-a-widget-says-in-which-other-period-its-sets-are-looked-at.md)).
A choice of the page is tried on two widgets that are different from each other, and their figures have to agree. Looked for in the rest of
what a control says: filters and periods go in the question of each widget as they are, and none depends on another.

**Guarded by.** `apps/web/src/server/model-query.test.ts` («one that is not compared shows the same stores as the one
next to it») and `apps/web/src/lib/page-editor/compare-widget.test.ts`, that fail with the old mistake.
