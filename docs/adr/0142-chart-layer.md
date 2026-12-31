# 0142. The chart layer: the only door to ECharts, with the style of the active theme

Phase and task: F2 · 2

Date: 2026-11-25. Status: accepted, reviewed (boundary F2-1). F2 task 2 (N3). It does not touch sensitive
paths.

## Decision

1. **Where it lives:** in a package of its own, `packages/charts` (`@mixto/charts`). It depends on `core` and
   on `echarts` 6.1.0, the version that was already in the lockfile. It does not know the app or React, so the
   app and the widgets can use it. It does not fit in `core` (the library would have to be put there) or in the
   app (nobody imports it).
2. **Only door.** `pnpm lint` (`scripts/check-deps.mjs`, rule 7) rejects another package importing or
   declaring `echarts`, `zrender` or an extension of theirs. `apps/chart-gallery` is left out. The layer does
   not deliver the instance or the library's types: it gives
   `createChart(caja, { tema, opción, idioma, movimiento })` and a handle with `setOption`, `setTheme`,
   `resize` and `dispose`.
3. **The style comes only from `chartTheme(tokens, modo)`** (ADR 0141): palettes, background, text, axes,
   grid, notice and typeface with its size. No tokens had to be added. No chart uses the diverging palette
   yet. The `oklch()` values are delivered in hexadecimal.
4. **A chart option does not write style.** `checkChartOption` rejects, on creating and on changing
   data, any key of color, typeface, shadow or style (at any level, also in a data item), hollow
   symbols, the notice in HTML, the ways of handing in whole options (`baseOption`, `media`, `timeline`)
   and unregistered series types. It does not look where the keys are names the data brings: the rows of
   `dataset.source` and the series names of `legend.selected`. The only style exception is
   `areaStyle: {}`, the way to request an area fill under a line. "Size" means typeface size, which the
   theme saves; point sizes and radii are layout.
5. **Canvas only, and the tooltip as drawn text** (`richText`). The HTML tooltip and vector rendering
   write `style` attributes, which the content policy blocks (ADR 0058 and 0137). The HTML tooltip case
   was verified in the browser (the walkthrough goes red with it). The vector case was seen in its
   output; the gallery had checked it in the browser.
6. **Highlighting.** The library lightens highlighted colors on its own. Filled marks request `inherit`
   and stand out with a text-color border. For line stroke and area that option does not exist: a
   `registerVisual` stage gives them the color the library assigned each series.
7. **The tooltip typeface is patched in the library.** In 6.1.0, `TooltipRichContent.setContent` does
   not pass the theme typeface to the text (it renders `sans-serif`, and marker spaces at 12 px). The
   theme cannot fix it, so `tooltip-font.ts` wraps the method.
8. **How it learns of a change, without reloading.** Tokens arrive via context from the workspace layout
   (`ChartThemeProvider`): re-requesting the screen (`router.refresh`, another workspace) brings new
   ones. The mode comes from `data-mode` on `<html>` (a `MutationObserver`) and `prefers-color-scheme`
   (`matchMedia`). The mode rule is in `chart-mode.ts` and a test compares it with `themeCss`'s
   selectors. If the resulting theme is the same, no redraw; if it changes, `setTheme` is used, and a
   test checks the result matches a new chart. The chart also redraws when its box resizes, and is
   rebuilt on language change. No animation with reduced motion.
9. **Sample screen** (a proposal, not requested by the plan) at `/w/[slug]/settings/appearance/charts`,
   with the `appearance.edit` permission and invented data.
10. **Nothing is measured with an unloaded typeface** (`fonts.ts`). The drawing library caches text
    measurements per font string (`ensureFontMeasureInfo`, in `zrender/lib/contain/text.js`) with no way
    to clear them: one measurement with the fallback typeface left legends, axes and tooltip badly
    spaced until reload, even after redrawing with the right one.
    - Before the first draw and each typeface change, the layer requests the faces `document.fonts`
      declares for the theme's families and waits for them. It requests **all** faces of each family
      (`face.load()`), not only those `document.fonts.load` would pick for a text: a later weight or
      character range would leave measurements taken without it. A system typeface declares no faces and
      is not awaited.
    - If it must draw without a family, it uses the list **without it** (generic `sans-serif` if empty).
      It is a different string: its measurements match what is shown, and the theme's string stays
      unmeasured.
    - **If loading fails**, that family is dropped: an errored face never reloads in the document, so
      nothing is ever measured or drawn with it. The next page retries.
    - **If loading does not finish**, after 3 s (`FONT_WAIT_MS`) the layer stops waiting and draws
      without that family: no chart is left undrawn. Each typeface has one deadline; changing theme or
      mode with the same typeface does not restart it. If the file arrives **later**, the chart redraws
      with it: its string was never measured, so measurements are right. So none of this depends on
      anything beating the deadline: it only bounds how long the box stays empty.
    - On a typeface change with a chart shown, the previous drawing stays while waiting (colors too, up
      to 3 s). New data shows immediately.
    - **With the factory typeface** (Outfit, `font-display: optional`, ADR 0144): if its file arrives
      late, Chrome considers the face loaded but does not use it in that document, canvas included
      (measuring with it matches the fallback). The chart redraws and looks the same, with measurements
      matching what is shown. The next page has it. The walkthrough "la letra de fábrica retenida"
      checks this in Playwright's Chromium; other browsers were not checked, and if one used the late
      typeface on canvas, the theme's string would be measured on redraw, with it in place.
    - It replaces the redraw on the browser's `loadingdone` event, which changed glyphs without
      remeasuring.
11. **Passing the same data again does not redraw** (`same-option.ts`). A re-requested screen (choosing
    a mode does it, after changing colors) rebuilds the same option, and the library, on receiving it,
    closed the tooltip and forgot legend selections. `setOption` compares with a copy of what was drawn;
    a new function counts as a change. A widget with functions in its option must pass the same ones
    while data is unchanged.

## How it is checked

`drawn.test.ts` renders in Node, as vector output, a chart per registered series type, with the factory
theme and an absurd one, light and dark. It checks what is **drawn** (not the style the layer builds) at
rest, with each series and data item highlighted, with the tooltip open and with the cursor on each
interactive piece. Every color, typeface and font size must come from the active theme. The
`testing/variants.ts` variants go through the same: switches that write no style and enable pieces with
their own colors (selection, bar background, pie without data, legend buttons, grid frame, minor splits,
end-of-line label, pointer handle, time axis). Six leaked and were closed with a token. In a
continuous-scale chart, blends of two consecutive sequential-palette steps are also allowed (the scale
gradient and its indicator). The absurd theme repeats no colors across modes, uses a size far from
factory (21) and includes two `oklch()`.

To see that in Node the test does two things: tells the library it is not in Node and has a box (without
that it builds no tooltip), and yields one animation frame before drawing (without that **no highlight
reaches the output** and the test passed green without looking).

In the browser, `e2e/graficos*.spec.ts` reads canvas pixels on desktop and phone.

For typefaces, `fonts.test.ts` uses fake faces and clock, and `e2e/graficos.spec.ts` an invented file
typeface (`e2e/letra-de-prueba.ts`) whose request it serves with `page.route`: held until the page asks
for it, answered 404, or unanswered until the chart is drawn. It compares the drawing (how far the
legend reaches, and the whole image) with the same chart drawn with the typeface preloaded, or with the
fallback alone. With the factory typeface held it compares with the fallback and checks, measuring on
canvas, that the document does not use it.

## What is assumed, and what happens if it fails

- That `TooltipRichContent.setContent` and the `registerVisual` stage stay as in 6.1.0, the exact
  version of the `package.json`. If another version changes them, `drawn.test.ts` goes red (or the layer
  fails to load, if the method disappears). At worst the tooltip typeface or a highlighted line's color
  looks wrong; no data at stake.
- That the modules `lib.ts` registers are the only ones that paint. A new one brings its own colors: a
  new series type does not pass without its sample (the test iterates `CHART_SERIES_TYPES`, and
  `FIXTURES`'s type requires it); a new component (slider zoom, paged legend, piecewise scale, markers)
  must be added to a sample by hand. Likewise a switch of a registered component: what is in no sample
  or variant is not checked.
- That the key filter covers ways of writing style. It goes by the name's shape. If one slipped through,
  that chart would have its own color; the drawing test sees it only in samples.

- That the theme typeface's faces are already declared when the chart is created, like a head
  stylesheet's. If a face were declared **after** the first draw with a string naming it, that string
  would already hold fallback measurements: text badly spaced until reload. Today no screen declares
  faces late. No data at stake.

## For the tasks that follow

- **Task 4 (widget contract):** a widget builds a `ChartOption` and uses the layer, never importing the
  library. Its formatters are text or functions without `rich` parts.
- **Number and date format:** axes and tooltip show numbers as the library writes them. The product
  format enters via `formatter` and `valueFormatter`.
- **Task 25 (components):** `Chart` (`apps/web/src/components/charts/chart.tsx`) is the app's component.
  The chart name is visible; the screen reader summary is the library's (ADR 0137) and needs
  improvement. `Chart` uses the **page** mode: inside a `data-mx-scope` panel (like the catalog's) it
  would draw in the user's mode, not the panel's. If the live catalog shows charts in both modes,
  `useChartTheme` must accept the mode.
- **Task 19:** diverging-palette charts need `chartStyle` to offer it.
- A new library module (brush, slider zoom, paged legend) is registered in `lib.ts` together with its
  drawing-test case.

## Note of 26-Nov-2026

The component catalog (task 25) draws in the user's mode and shows no charts: `Chart` is unchanged. See
[ADR 0161](0161-base-components-and-live-catalog.md).

## Note of 26-Nov-2026

What point 11 and "For the tasks that follow" say about formatters changes. A chart option **no longer
carries functions or templates**: the layer rejects any `formatter`, `valueFormatter` and relatives,
like style, and applies its own with the single format function. Each axis, series or scale states its
format with `valueFormat`, and `createChart` receives what to write with (`values`). A time axis only
accepts unambiguous instants. See [ADR 0164](0164-a-single-format-function.md), points 9 to 13.

## Note of 2026-11-26 (F2 task 9)

`ChartThemeProvider` is now in `components/charts/chart-theme-provider.tsx` and `useChartTheme` stays in
`chart-theme.tsx`, so the shell does not load Zod in the browser (ADR 0166).

## Note of 26-Nov-2026

The layer touches another library internal, besides the two in "What is assumed": its time scale's
`getTicks`, to place ticks in the workspace's zone. See [ADR
0169](0169-time-axis-marks-in-the-workspace-zone.md).

## Note of 27-Nov-2026 (ADR 0194)

`ChartThemeProvider`, `useChartTheme` and the mode rule (`chart-mode.ts`) no longer live in `apps/web`:
they moved to `@mixto/widgets-kit` (`chart-tokens`, `chart-theme`), together with `Chart`'s drawing
(`ChartCanvas`), so widgets can draw too. Where this ADR names
`components/charts/chart-theme-provider.tsx`, `chart-theme.tsx` or `lib/chart-mode.ts`, the shared piece
applies. The layer adds marks over a series, five modules (`boxplot`, `radar`, `treemap`, `sankey`,
`tree`) and three declarations (`projected`, `spacer`, `markArea.filled`), which are still not style in
the option. Heatmap cell labels now carry their own background. See [ADR
0194](0194-charts-inside-a-widget.md).
