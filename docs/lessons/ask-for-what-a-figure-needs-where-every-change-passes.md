# Ask for what a figure needs where every change passes, not in the screen that turned it on

Date: 2027-01-01

**What happened.** The heat map asks for the average of each row apart from its cells. It was written in the
panel of the widget, the only place where its measure could be changed that day. Another branch was moving
that choice out of the panel: joined, changing the measure would have left the averages of the previous one
beside the new cells, with nothing on screen to tell. It was found before publishing, on comparing both
branches.

**Cause.** What one part of the document needs from another was kept up by a screen, and not by the document.

**Since then.** It is settled in the one function through which every change of the editor is written. The
widget also compares what it was given with what it draws, and leaves out an average of something else.

**Guarded by.** `apps/web/src/lib/page-editor/option-shapes.test.ts`, which changes a field without the panel,
and `packages/widget-heatmap/src/read.test.ts`, which gives the map an average of another measure.
