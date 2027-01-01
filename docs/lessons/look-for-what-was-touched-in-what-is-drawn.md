# Look for what was touched in what is drawn, not in what is coming

Date: 2027-01-01

**What happened.** On an empty page, touching a proposed chart sometimes did nothing: no chart was added and
nothing was said. It happened while another chart was on its way to take its place, or right after choosing
other data beside the page. A walk that starts by touching one (`page-origin`) failed now and then because of
it, also on branches that had not changed anything near it. After choosing other data, the charts that were
waiting to be chosen, because reading them costs, also said they had failed until the new drawing arrived.

**Cause.** What is proposed changes as soon as data arrive or other data are chosen; what is drawn changes only
when the server returns the next drawing. The touched chart was looked for among the proposed ones, so in
between, one that was still on screen was not found. Which ones wait to be chosen was forgotten with the data
they belonged to, also while they were still drawn.

**Since then.** Each chart is kept by the name it is drawn with for as long as the editor is open, and what
waits to be chosen goes on saying so while it is drawn. The other places that draw a page while it is written
were looked at: on a page with charts, touching one that was just taken away rightly does nothing, and nothing
is chosen in the preview of the gallery.

**Guarded by.** `apps/web/e2e/starting-charts.spec.ts`, which holds the next drawing and looks and touches
meanwhile.
