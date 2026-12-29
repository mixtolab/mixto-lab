# 0142. The chart layer: the only door to ECharts, with the style of the active theme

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
4. **A chart option does not write style.** `checkChartOption` rejects, on creating and on changing data, any
   key of color, typeface, shadow or style (at any level, also in a data item), hollow symbols, the notice in
   HTML, the ways of handing in whole options (`baseOption`, `media`, `timeline`) and unregistered series
   types. It does not look where the keys are names the data brings: the rows of `dataset.source` and the
   series names of `legend.selected`. The only style exception is `areaStyle: {}`, which is how filling under a
   line is asked for. "Size" is that of the typeface, which is the one the theme saves; that of a point or a
   radius are layout.
5. **Canvas only, and the notice as drawn text** (`richText`). The notice in HTML and vector drawing write
   `style` attributes, which the content policy blocks (ADR 0058 and 0137). That of the notice in HTML was
   checked in the browser (the walk goes red with it). That of vector drawing was seen in its output; in the
   browser the gallery had looked at it.
6. **Highlighting.** The library lightens on its own the color of what is highlighted. Marks with fill ask for
   `inherit` and stand out with a border of the text color. For the stroke and area of a line that does not
   exist: a stage registered with `registerVisual` gives it the color the library itself assigned to each
   series.
7. **The notice's typeface is corrected in the library.** In 6.1.0, `TooltipRichContent.setContent` does not
   pass the theme's typeface to the text (it comes out `sans-serif`, and the spaces of the marker, at 12 px).
   The theme cannot fix it, so `tooltip-font.ts` wraps that method.
8. **How it learns of a change, without reloading.** The tokens arrive by context from the workspace layout
   (`ChartThemeProvider`): on asking for the screen again (`router.refresh`, another workspace) the new ones
   arrive. The mode is taken from `data-mode` on `<html>` (a `MutationObserver`) and from
   `prefers-color-scheme` (`matchMedia`). The mode rule is in `chart-mode.ts` and a test compares it with the
   selectors of `themeCss`. If the resulting theme is the same, it is not redrawn; if it changes, `setTheme` is
   used, and a test checks that it ends up the same as a new chart. The chart is also redrawn when the size of
   its box changes, and is built again on changing language. With reduced motion there is no animation.
9. **Sample screen** (a proposal, the plan did not ask for it) at `/w/[slug]/settings/appearance/charts`, with
   the `appearance.edit` permission and invented data.
10. **Nothing is measured with a typeface that did not load** (`fonts.ts`). The drawing library saves the text
    measures for each typeface string (`ensureFontMeasureInfo`, in `zrender/lib/contain/text.js`) and offers no
    way to delete them: a single measure taken with the replacement typeface left legends, axes and notice badly
    spread until reload, even if it was later redrawn with the good typeface.
    - Before the first drawing and each typeface change, the layer asks for the faces `document.fonts` declares
      for the theme's families and waits for them. It asks for **all** those of each family (`face.load()`), not
      only those `document.fonts.load` would choose for a text: another weight or another character range
      arriving later would leave measures taken without it. A system typeface declares no faces and is not
      waited for.
    - If it has to draw without a family, it draws with the list **without it** (the generic `sans-serif` if
      none is left). It is another string: its measures are those of what is seen, and the theme's string stays
      unmeasured.
    - **If the load fails**, that family is left out: a face with an error does not load again in the document,
      so nothing is ever measured or drawn with it. The next page tries again.
    - **If the load does not finish**, at 3 s (`FONT_WAIT_MS`) the layer stops waiting and draws without that
      family: no chart is left undrawn. Each typeface has a single deadline; changing theme or mode with the
      same typeface does not start it again. If the file arrives **afterwards**, the chart is redrawn with it:
      its string was never measured, so the measures come out right. That is why none of this depends on
      something taking less than the deadline: the deadline only decides how long the box can be empty.
    - On a typeface change with a chart on screen, the previous drawing stays while it waits (its colors too,
      up to 3 s). New data are seen instantly.
    - **With the factory typeface** (Outfit, `font-display: optional`, ADR 0144): if its file arrives late,
      Chrome takes the face as loaded but does not use it in that document, on a canvas either (measuring with
      it gives the same as with the replacement one). The chart is redrawn and ends up the same, with the
      measures of what is seen. The next page already has it. The walk "la letra de fábrica retenida" checks it
      in Playwright's Chromium; whether other browsers do the same was not looked at, and if one used the late
      typeface on the canvas, the theme's string would be measured on redrawing, with it already in place.
    - It replaces the redraw on the browser's `loadingdone` notice, which changed the letters without measuring
      them again.
11. **Giving the same data again does not redraw** (`same-option.ts`). A screen that is asked for again
    (choosing a mode does it, after changing the colors) builds the same option again, and the library, on
    receiving it, closed the notice and forgot what was chosen in the legend. `setOption` compares with a copy
    of what was drawn; a new function counts as a change. A widget with functions in its option has to give the
    same ones while the data do not change.

## How it is checked

`drawn.test.ts` draws in Node, as a vector drawing, a chart for each registered series type, with the factory
theme and with an absurd one, in light and in dark. It looks at what is **drawn** (not the style the layer
builds) at rest, with each series and each data item highlighted, with the notice open and with the cursor over
each piece that responds. Every color, typeface and type size has to be of the active theme. Besides, the
variants of `testing/variants.ts` go through the same: switches that do not write style and turn on pieces with
their own colors (selecting, bar background, pie without data, legend buttons, grid frame, minor divisions,
label at the end of a line, pointer handle, time axis). Six of them leaked and were closed with a token. In a
chart with a continuous scale, mixes of two consecutive steps of the sequential palette are also admitted (the
scale's gradient and its indicator). The absurd theme does not repeat colors between modes, uses a size far from
the factory one (21) and brings two `oklch()`.

For that to be seen in Node the test does two things: it tells the library that it is not in Node and that it
has a box (without that it does not build the notice), and it gives one animation frame before drawing (without
that **no highlight reaches the drawing** and the test passed green without looking at it).

In the browser, `e2e/graficos*.spec.ts` reads the canvas pixels on desktop and on phone.

For the typeface, `fonts.test.ts` uses fake faces and clock, and `e2e/graficos.spec.ts` an invented file
typeface (`e2e/letra-de-prueba.ts`) whose request it serves with `page.route`: held back until the page asked
for it, answered with 404, or without an answer until the chart is seen drawn. It compares what is drawn (how
far the legend reaches, and the whole image) with the same chart made with the typeface already loaded, or with
the replacement one alone. With the factory typeface held back it compares with the replacement one and checks,
measuring on a canvas, that the document does not use it.

## What is assumed, and what happens if it fails

- That `TooltipRichContent.setContent` and the `registerVisual` stage stay as in 6.1.0, the exact version of
  the `package.json`. If another version changes them, `drawn.test.ts` goes red (or the layer fails on loading,
  if the method disappears). What would look wrong is the notice's typeface or the color of a highlighted line;
  there is no data at stake.
- That the modules `lib.ts` registers are the only ones that paint. A new one brings its own colors: a new
  series type does not pass without its sample (the test walks `CHART_SERIES_TYPES`, and the type of
  `FIXTURES` demands it); a new component (zoom with slider, paged legend, piecewise scale, marks) has to be
  added to a sample by hand. The same for a switch of an already registered component: what is not in a sample
  or in a variant is not looked at.
- That the key filter covers the ways of writing style. It goes by the shape of the name. If one escaped, that
  chart would have a color of its own; the drawing test sees it only in the samples.

- That the faces of the theme's typeface are already declared when the chart is created, like those of a
  stylesheet in the head. If a face were declared **after** the first drawing with a string that names it, that
  string would already have the replacement measures: the text would stay badly spread until reload. Today no
  screen declares faces late. There is no data at stake.

## For the tasks that follow

- **Task 4 (widget contract):** a widget builds a `ChartOption` and uses the layer; it does not import the
  library. The formatters it needs are text or functions without `rich` parts.
- **Number and date format:** axes and notice show numbers as the library writes them. The product's format
  comes in through `formatter` and `valueFormatter`.
- **Task 25 (components):** `Chart` (`apps/web/src/components/charts/chart.tsx`) is the app's component. The
  chart's name goes visible; the screen reader summary is that of the library (ADR 0137) and will have to be
  improved. `Chart` uses the mode of the **page**: inside a panel with `data-mx-scope` (like those of the
  catalog) it would be drawn with the person's mode, not with the panel's. If the live catalog shows charts in
  both modes, `useChartTheme` has to accept the mode.
- **Task 19:** charts with the diverging palette need `chartStyle` to offer it.
- A new module of the library (brush, zoom with slider, paged legend) is registered in `lib.ts` together with
  its case in the drawing test.

## Note of 26-Nov-2026

The component catalog (task 25) is drawn in the person's mode and does not show charts: `Chart` does not
change. See [ADR 0161](0161-base-components-and-live-catalog.md).

## Note of 26-Nov-2026

What point 11 and "For the tasks that follow" say about formatters changes. A chart option **no longer brings
functions or templates**: the layer rejects any `formatter`, `valueFormatter` and their relatives, the same as
style, and puts its own with the single format function. Each axis, series or scale says which form it uses
with `valueFormat`, and `createChart` receives what to write with (`values`). A time axis only accepts instants
without ambiguity. See [ADR 0164](0164-a-single-format-function.md), points 9 to 13.

## Note of 2026-11-26 (F2 task 9)

`ChartThemeProvider` is now in `components/charts/chart-theme-provider.tsx` and `useChartTheme` stays in
`chart-theme.tsx`, so that the shell does not load Zod in the browser (ADR 0166).

## Note of 26-Nov-2026

The layer touches another internal piece of the library, besides the two of "What is assumed": `getTicks` of its
time scale, to put the marks in the workspace's zone. See
[ADR 0169](0169-time-axis-marks-in-the-workspace-zone.md).

## Note of 27-Nov-2026 (ADR 0194)

`ChartThemeProvider`, `useChartTheme` and the mode rule (`chart-mode.ts`) no longer live in `apps/web`: they
moved to `@mixto/widgets-kit` (`chart-tokens`, `chart-theme`), together with the drawing of `Chart`
(`ChartCanvas`), so that a widget can also draw. Where this ADR names
`components/charts/chart-theme-provider.tsx`, `chart-theme.tsx` or `lib/chart-mode.ts`, the common piece holds.
The layer adds marks over a series, five modules (`boxplot`, `radar`, `treemap`, `sankey`, `tree`) and three
declarations (`projected`, `spacer`, `markArea.filled`), which still are not style in the option. The label of
a heatmap cell now carries its own background. See [ADR 0194](0194-charts-inside-a-widget.md).
