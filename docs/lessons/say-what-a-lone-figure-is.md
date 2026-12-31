# Say what a figure is wherever it is written alone

Date: 2026-12-30

**What happened.** Under a line chart there was a "-5" with nothing beside it. Whoever looked at it
asked where it came from: it was read as a mistake.

**Cause.** It was the lowest mark of the axis, left by itself when the rest of the scale was taken out.

**Since then.** Zero inside a plot is a line with its name, and an axis that starts somewhere else says it
in words. When a scale is simplified, what is left has to be understood without the rest.

**Guarded by.** `packages/charts/src/columns.test.ts`, for the lines.
