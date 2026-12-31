# Try every control of a panel in every form of the chart

Date: 2026-12-30

**What happened.** The panel of the bars had two controls that broke the chart: the colors by sign, with a
goal on an axis, and a last column that is not over, without rows. Fourteen more were offered in some
form where they changed nothing, such as the differences of a table that was not there, and one was
hidden where it did change the chart.

**Cause.** Each control was tested where it works. Nobody tried it with the other choices, and the panel
only knew how to ask for several conditions at once, not for one or another.

**Since then.** A control is offered only where it does something: `when` takes another condition that is
enough (`or`). A first review by hand, one form at a time, missed those fifteen, so a test draws the
whole chart in nine forms with twelve kinds of data and changes every control. A new control that is not in it
turns it red. The line chart, the combined one and the table have not been tried this way.

**Guarded by.** `packages/widget-bar-chart/src/panel.test.tsx`, that fails with each of those mistakes.
