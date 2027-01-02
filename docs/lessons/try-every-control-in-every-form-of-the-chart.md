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
turns it red. The combined chart was then tried the same way, and it found that every control broke it without a
single row, and that points on stems changed with three choices of a line that was not there. The table was
tried on 2027-01-01, after its panel had been looked at by hand: seven ways of drawing a name still offered
rules, which measure nothing of a name, and a name could say which change is good. The line chart has not been
tried this way.

The 100 % bars were tried on 2027-01-02, and what a control does there depends on which data is given, not only on
another control: the order of the bars does nothing with a single one. A panel can say it now (`filled` and
`orFilled`). The same test found one that did nothing at all: the decimals of a change never reached the one that is in
points, in any widget that says its parts.

**Guarded by.** `packages/widget-bar-chart/src/panel.test.tsx`,
`packages/widget-combo-chart/src/panel.test.tsx`, `packages/widget-table/src/panel.test.tsx`,
`packages/widget-percent-bars/src/panel.test.tsx` and `packages/widgets-kit/src/parts/writers.test.ts`, that fail with
each of those mistakes.
