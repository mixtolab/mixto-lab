# Walk the editor with the pointer too

Date: 2027-01-02

**What happened.** The settings of a filter could not be opened with the mouse. Clicking it opened its list of values, and
that was all there was to click. Every filter of a page was configured in a walk, and none noticed.

**Cause.** In the editor, a click on something that does a thing of its own does not choose its widget. Of a chart there is
always another part to click; a filter is its button from edge to edge. The walks opened the settings with the key that is
there for whoever does not use a pointer, because it was easier to find by its name.

**Since then.** A click on a widget without a frame does both things: it is used and it is chosen. And a walk of the editor
chooses what it configures the way most people do, with at least one of each kind by the keyboard.

**Guarded by.** `apps/web/e2e/gallery-filters.spec.ts` («two selects and a date range filter together, like the source»),
that fails with the old mistake.
