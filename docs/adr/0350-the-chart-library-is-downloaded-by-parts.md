# 0350. The chart library is downloaded by parts

Phase and task: Fix

Date: 2026-12-31. Status: accepted.

## What was happening

The chart layer registered every chart type and piece on loading (ADR 0142), so a page with one line
chart downloaded all of them.

## Decision

- What every chart uses is registered on loading (`lib.ts`): canvas, grid, tooltip, the screen reader
  summary and the layer's own stages. Each series type and each other piece is in `modules.ts`, and
  is downloaded when an option asks for it.
- `createChart` still hands back its handle at once. A chart whose modules are not there yet is drawn
  when they arrive, with the latest data and theme, as it already does while a font loads.
- The library hands a chart the stages registered when it is created. A chart that later asks for a
  module it did not have is made again, without its entrance. Until then the previous drawing stays.
- The layer's stages that ran at the same priority as the visual map's color encoding now run just
  behind it, so the order does not depend on which arrives first.
- Each module is imported by its own file. Through `echarts/charts` or `echarts/components` the
  bundler leaves all of them in the file every chart downloads.
- The drawing tests use `chart.ts`, which registers everything. `modules.test.ts` draws each fixed
  option in its own process with only its modules and compares it with the whole library.
- `e2e/chart-modules.spec.ts` holds the budget: all the script of a page with one line chart, and
  that no other chart type is in it.

A new module goes in `modules.ts` and `all-modules.ts`, with its case in `drawn.test.ts`. This
replaces what ADR 0142 says about registering it in `lib.ts`.

## What it costs

A page downloads more files, and a chart that changes to a type not yet downloaded loses what was
chosen on it (hidden series, zoom). If a file does not arrive, that chart stays undrawn until its data
change, and the error is in the console.

## Not chosen

Loading the whole library on demand would leave a page with no chart lighter, but every page with a
chart would download the same as before.
