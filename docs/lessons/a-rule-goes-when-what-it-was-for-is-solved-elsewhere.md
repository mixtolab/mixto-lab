# A rule goes when what it was for is solved elsewhere

Date: 2027-01-02

**What happened.** On filtering by one chain, the figures said that it sold 3.5 % less than the year before, and the line
under them, 7.8 % less. The stores had been closed on a holiday, and the line left out that day with all that had been sold
on its pair.

**Cause.** The line compared only the days with a figure on both sides, so as not to compare half a month with a whole one. Later
the engine learned to cut the other period, which solves it for every widget, and nobody went back to the rule of the line. It
was left doing only the other thing it did: dropping days.

**Since then.** Whoever solves something in the engine looks for what the widgets did in its place, and takes it out or says what
it is still for. And the total of a widget is compared with that of another one on the same page, with a filter that leaves
days and groups without rows, and not only with everything chosen: with all the stores, every day has sales.

**Guarded by.** `packages/widgets-kit/src/columns.test.ts`, `packages/widgets-kit/src/gathered.test.ts` and
`packages/widget-line-chart/src/figures.test.ts` («ADR 0471»), and `apps/web/src/server/model-query.test.ts` («says whether all
that the other period had is in some row»).
