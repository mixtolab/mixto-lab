# Load the parts of what is drawn, not only of what was asked for

Date: 2026-12-31

**What happened.** With the chart library coming by parts, the goal of the tallest bar was not drawn in
the app: the axis no longer reached it. Every test and every walk was green. It was seen on looking at
the page before opening the pull request.

**Cause.** The layer adds a series of points of its own so that an axis reaches a goal. The parts to load
were taken from the series somebody asked for, and nobody had asked for points. Without its part the
library leaves a series out and, once built, says nothing. The test that draws with only some parts could
not see it: its helper imported a file that registers them all.

**Since then.** What the layer adds comes from one place, and what to load is read from there too. A test
of what happens without something is seen failing without it before it is trusted.

**Guarded by.** `packages/charts/src/modules.test.ts`: each fixed option asks for every type that reaches
the library, and is drawn with only those as with all of them.
