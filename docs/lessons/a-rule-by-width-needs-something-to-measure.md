# A rule by width needs something to measure

Date: 2027-01-02

**What happened.** The filters that do not fit went on to another line in the editor and not in the published page, which is
the one everybody opens. At 1440 px the seventh was past the edge.

**Cause.** The rule was written by the width of the container (`@cell-xl:`), and the bar had none of its own. In the editor it
found the one of the preview, which has nothing to do with it; in the published page there is none, and the browser does not
say so: the rule just never comes in. It was looked at only in the editor. Its unit test read that the class was written.

**Since then.** Whoever writes a rule by width says in the same component what is measured. And what is changed in how a page
is drawn is looked at in the published page too, not only in the editor.

**Guarded by.** `apps/web/e2e/filtros-de-la-pagina.spec.ts` («los filtros que no caben pasan a otra línea…»), in the published
page, with the bar on its own line and over some tabs.
