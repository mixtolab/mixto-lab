# Two widgets of a page say the same of the same data

Date: 2027-01-02

**What happened.** On the 2nd of the month, a row of figures said that the year before had sold 428 million, and the line
under it, 179. Both were compared with the database before, and both were right: one of two days, the other of the only day
with sales loaded.

**Cause.** Up to the same point was up to today, whether or not the sales of today had arrived. The line got around it by
adding up only the days that both periods have, so the mistake was in every other widget and looked like a mistake of the
line.

**Since then.** The other period stops at the last day with rows of each table
([ADR 0470](../adr/0470-the-same-point-is-the-last-day-with-data.md)). And a page is looked at with a day still to arrive,
which is how almost every source is every morning: with all its days loaded, nothing of this is seen.

**Guarded by.** `apps/web/src/server/model-engine.test.ts` («the same point is the last day with data…» and «each table
stops at its own last day…»), that fail with the old mistake.
