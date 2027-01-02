# Every way of adding a widget asks for the same

Date: 2027-01-02

**What happened.** On a page with the month in progress, three widgets compared two days of sales with the whole month of
the year before, and the others with the same two days. One control said the period for all of them. Each figure was right
for what its widget asked, so no test of the engine could see it: it was seen when every figure of the screen was compared
with the database.

**Cause.** Comparing up to the same day was written only by the switch of the panel. Adding a widget from the gallery, and
choosing a metric that looks at the other period, write the comparison by themselves, and left it out. Their tests asked
for exactly what they wrote, so they kept the difference in place.

**Since then.** What the editor starts with a choice already made is the same whichever way it starts
([ADR 0469](../adr/0469-a-period-may-end-today.md)). And a page that is checked against its source is checked with a
period in progress too: with a finished one both ways give the same figure.

**Guarded by.** `apps/web/src/lib/page-editor/compare-widget.test.ts` («a figure that looks at the other period brings
one, and only goes where it is drawn») and `apps/web/src/lib/page-editor/page-editor.test.ts` («con un solo período no lo
nombra; con dos, dice cuál»), that fail with the old mistake.
