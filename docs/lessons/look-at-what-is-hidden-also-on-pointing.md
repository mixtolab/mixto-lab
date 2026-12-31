# Look at what is hidden also on pointing at it

Date: 2026-12-31

**What happened.** With bars compared with another period, a gray line joined the levels that were already
drawn over each bar. Once it was taken away, a point of the color of the bars still showed up over the
column that was pointed at.

**Cause.** That line is only there to say its values, and the layer hides it. The step that puts a plot in
columns wrote its opacity again, and the look of a highlighted point has its own, which nobody had taken
away. The first test only looked at the chart at rest. The second one passed with the mistake too: what is
highlighted takes its look on being painted, and the test read it before.

**Since then.** What is hidden is hidden at rest and highlighted, where the layer decides it
(`declared.ts`), and the step of the columns leaves it alone. It was the same in the bars, which use the same
layer. A test of what is highlighted paints first, and is seen failing without the fix.

**Guarded by.** `packages/charts/src/two-measures.test.ts`, that fails without either of the two fixes.
