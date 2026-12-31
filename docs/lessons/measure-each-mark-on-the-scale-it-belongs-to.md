# Measure each mark on the scale it belongs to

Date: 2026-12-31

**What happened.** On the chart with two axes, a goal written for the lines was drawn on the scale of
the bars.

**Cause.** The piece the series widgets share put every line and band on the first series of the left
axis, and no option could say otherwise.

**Since then.** A line or band of that chart says its axis (ADR 0347). Annotations already went on
their series; the other widgets have one value axis.

**Guarded by.** `packages/widgets-kit/src/series.test.ts`, «the axis of a mark».
