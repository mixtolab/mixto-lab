# Let a long name go on in the next line where the chart is narrow

Date: 2026-12-31

**What happened.** Pointing at a small chart, the box that says the figure was cut on its right side. With
a longer name the figure itself was out of sight.

**Cause.** The box is drawn on the canvas of the chart, which cuts what does not fit in it, and the library
writes each name in one line, however long. It was only looked at in wide charts and with short names. The
fold the library offers is no way out: tried first, it split the figures and joined the lines.

**Since then.** In a box wider than its chart the names go on in the next line, by their words, and the
figure stays whole (`tooltip-font.ts`), in every chart.

**Guarded by.** `packages/charts/src/tooltip-width.test.ts`, "fits in a narrow chart: a long name goes on in
the next line, and the figure stays whole".
