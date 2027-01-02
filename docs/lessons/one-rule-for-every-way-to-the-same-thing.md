# Give every way to do the same thing the same rule, in one place

Date: 2027-01-02

**What happened.** Taking a widget out of a page left its gap. When it was looked at, so did moving it to one side,
making it narrower, sending it to a tab and making it lower from the panel with a taller one beside it.

**Cause.** There was a rule for the gaps of a grid, and only the handle used it. The height of the panel had been
written before with a calculation of its own, and taking out was written after without any: its tests looked at the data
and the filters that go with a widget, and not at where the rest stayed.

**Since then.** All of them go through `settle` in `arrange.ts` ([ADR 0453](../adr/0453-what-rested-on-a-widget-comes-up.md)).
When something is changed that can be done in more than one way, the other ways are looked for and tried too.

**Guarded by.** `apps/web/src/lib/page-editor/arrange.test.ts`, with 400 made up pages where nothing may be over another, go down or move without
having rested on the one that went, and `apps/web/e2e/editor-arrange.spec.ts`.
