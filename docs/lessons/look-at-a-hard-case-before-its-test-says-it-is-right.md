# Look at how a hard case is drawn before a test says it is right

Date: 2026-12-30

**What happened.** A line of a value that was the same every day was a thin line in an empty plot, over an
axis that began at 20 for values of 48. Whoever opened the page asked if it had been left empty.

**Cause.** The axis stays close to the values so that what moves is seen, and there nothing moved: the
library made up a range around the value. The case had a test, and it asked for that very drawing:
nobody had looked at it.

**Since then.** The hard cases of a widget (nothing, one value, all the same, all negative, the longest) are
looked at on screen before their test is written, at the size the widget asks for.

**Guarded by.** `packages/widget-line-chart/src/axis-start.test.ts`, "is zero when nothing moves". That
somebody looked is up to whoever writes the test.
