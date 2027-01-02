# One choice on a page means the same in every widget, also in those that work differently

Date: 2027-01-02

**What happened.** With «Comparable» chosen at the top of a page, the row of figures showed the sales of 157 stores and
the heatmap by hour, beside it, those of all of them. 84 cells of 84 were different from the source asked about the same
stores. Every test of the sets passed.

**Cause.** Who is comparable depends on a second period, and each widget took it from its own comparison. A heatmap has none,
so for it everybody was comparable. The tests asked one question at a time and always with a comparison.

The first correction looked only at the other period, and left out a line with all the history: it does not follow the days
chosen above, so it was still of everybody. It was found by comparing every widget of the page with the source, one by one,
and not only the ones that had failed.

**Since then.** A widget says in which periods its sets are looked at, apart from those of its figures, and the
editor writes the ones of the page ([ADR 0467](../adr/0467-a-widget-says-in-which-periods-its-sets-are-looked-at.md)).
A choice of the page is tried on one widget of each kind: one that is compared, one that is not, one compared with
something else and one that shows other days. Their figures have to be of the same ones.

**Guarded by.** `apps/web/src/server/model-query.test.ts` («one that is not compared shows the same stores as the one
next to it» and «one that shows all its history is of the stores of the days chosen above») and `apps/web/src/lib/page-editor/compare-widget.test.ts`, that fail with the old mistake.
