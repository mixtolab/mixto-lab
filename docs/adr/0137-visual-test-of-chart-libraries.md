# 0137. Visual test of chart libraries: ECharts and Vega-Lite

Date: 2026-11-24. Status: accepted, reviewed (boundary F2-1). F2 task 1 (N3).

**Library decision: ECharts** for the catalog charts (the team, 24-Nov-2026, on the proposal below). The
declarative grammar of the charts the agent writes is still open (see "Recommendation").

## How to look at it

From the repository root, after `pnpm install --frozen-lockfile`:

| What for            | Command                                                | What it leaves                                                                    |
| ------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Open the gallery    | `pnpm --filter @mixto/chart-gallery gallery`           | Builds the site, serves it on a free port and says the address                    |
| Only build the site | `pnpm --filter @mixto/chart-gallery build`             | `apps/chart-gallery/dist/site/` with its `index.html`; also opens on double click |
| Captures (96)       | `pnpm --filter @mixto/chart-gallery captures`          | `apps/chart-gallery/dist/site/captures/`, with its `index.html`                   |
| Measures            | `pnpm --filter @mixto/chart-gallery measure [nombres]` | The tables below and their data in `apps/chart-gallery/dist/measures/`            |

Captures and measures use the Chromium of Playwright 1.63.0
(`pnpm --filter @mixto/chart-gallery exec playwright install chromium` if it is missing). The captures are the
twelve charts of each candidate on desktop (1280 × 800) and phone (390 × 844, at double density), in light and
in dark: 12 × 2 × 2 × 2. Chart 12 goes dark in both modes.

In the gallery one changes the mode, the language, the drawing (canvas or SVG) and the style: **factory theme**
or **library default**. Visual quality is judged by looking, and belongs to the team.

## What was decided about the test

1. **The gallery is a separate package, `apps/chart-gallery`.** No product package declares or imports it
   (`src/apart.test.ts` checks it). The image copies only the built app, so it does not get in. It goes in
   `apps/` so that the same checks as the rest look at it (lint, `check:deps`, `check:supply`,
   `check:agnostic`, turbo and the gate). The built site and the captures are not uploaded to the repo: they
   come out with a command.
2. **Two candidates, without a third.** Observable Plot does not bring zoom or selection of its own; uPlot only
   covers series on axes, not donut, funnel or heatmap; Chart.js brings no funnel or heatmap without
   third-party extensions. There is no written reason to believe one of them wins. It is what is known of them,
   not something measured here.
3. **The same data** come out of a seeded generator (`src/data.ts`), and the texts from a dictionary of its own
   in Spanish and English.
4. **The theme comes from the factory theme of `@mixto/core`.** The build reads it, passes it through its
   versioned document and puts it in the bundle. `src/tokens.ts` builds the chart tokens; the style of each
   library (`src/echarts/theme.ts`, `src/vega/config.ts`) only uses those tokens, and the options of the twelve
   charts carry no colors.
5. **What today's theme does not bring is derived from other tokens of it:** axes from `mutedForeground`, grid
   from `border`, notice from `surface`, `surfaceForeground` and `border`, continuous scale from `muted` to
   `chart1`, and the interface typeface. No token was added: it is a saved document and belongs to task 24.
6. **Each candidate is measured as it could go to the product**, under the app's content policy (ADR 0058:
   neither `eval` nor inline styles). Vega goes with `vega-interpreter`, without it it does not draw. ECharts
   goes with the notice drawn inside the chart (`renderMode: "richText"`), because its HTML notice loses the
   format. The policy is copied in `scripts/csp.ts`: nobody imports the app. If that of the app changes, the copy
   gets old and only this measure is wrong.

These are a **proposal**, because the plan did not ask for them: measuring each candidate under the app's content
policy, converting to hexadecimal the colors in `oklch()`, the "library default" style as a switch of the
gallery, not uploading the site or the captures to the repo, and the test `src/apart.test.ts`.

## That every color comes from the theme

- `src/theme-only.test.ts`: no file of the gallery writes a color; the style of each candidate, with the factory
  theme and with one of absurd colors, uses only colors of that theme; the specifications carry no colors;
  changing `chart1` changes the style of both.
- In the browser (`measure theme`): the gallery is opened with an absurd theme put in before loading, without
  touching its code, and the colors of the vector drawing are gathered, at rest and with the notice open.

What was run is what is above: the absurd theme put in from outside and the unit test that changes `chart1`.
Since the build reads `defaultThemeTokensV1`, a change in `packages/core/src/theme.ts` reaches the gallery on
building it again; that follows from the code and was not run by editing that file.

## The measures

Machine of the measures: Apple M4 Pro, 12 cores, 24 GB, macOS (darwin 25.5.0 arm64), headless Chromium
153.0.8010.12, Node 24.22.3.

Each table comes out of `pnpm --filter @mixto/chart-gallery measure <nombre>`; without a name, all come out.

### Weight it adds to the browser (`measure weight`)

Bundled with the same esbuild 0.25.12, minified; in thousands of bytes. It does not count the options of each
chart or the page.

| Candidate                                                          | Uncompressed | gzip -9 | brotli |
| ------------------------------------------------------------------ | ------------ | ------- | ------ |
| ECharts (modules of the twelve charts, canvas and SVG, `aria`)     | 714          | 243     | 204    |
| Vega-Lite in the browser (vega, vega-lite, interpreter and notice) | 804          | 277     | 236    |
| Only Vega, if the specification is compiled on the server          | 548          | 195     | 166    |

The third row is a weight, not a tested way: the gallery compiles in the browser.

The initial load of the app does not change. The app was built twice, on `main` without this branch and with it,
with `pnpm turbo run build --filter=@mixto/web --force`, and the first-load files of each route that
`.next/diagnostics/route-bundle-stats.json` lists were added up. Uncompressed they are equal byte for byte in
the 21 routes; with gzip -9, 7 are equal and 14 differ by 3 bytes or less. No file of `.next/static` or of
`.next/standalone/apps` names `echarts`, `vega` or `zrender` as a word, and the built app does not carry those
packages.

### Drawing with 50,000 points (`measure draw`)

Median of 10 runs in milliseconds, a new page in each one, from when the drawing is asked for until two frames
after the library's finished notice (it includes building the style and, in Vega-Lite, compiling; reading a
pixel forces the canvas to finish). The variants are alternated. The two frames put a floor of some 17 to 33 ms.
The figures fall on multiples of a frame: the resolution is some 17 ms, and two variants less than that apart
(like ECharts with and without `lttb`) cannot be told apart. Two runs: with the machine free (load 3.6) and with
other jobs on top (load from 56 to 49, already with the final code). The first is the one that holds; the second
shows that the proportion holds up.

| Variant                                                               | Free: median (minimum and maximum) | Loaded: median (minimum and maximum) |
| --------------------------------------------------------------------- | ---------------------------------- | ------------------------------------ |
| **ECharts, canvas, without downsampling**                             | **67** (64 and 67)                 | 84 (82 and 117)                      |
| **Vega-Lite, canvas, interpreter**                                    | **283** (282 and 286)              | 334 (332 and 352)                    |
| ECharts, canvas, with its `lttb` downsampling                         | 67 (65 and 69)                     | 86 (68 and 102)                      |
| Vega-Lite, canvas, compiled expressions (asks for `unsafe-eval`)      | 100 (98 and 102)                   | 133 (115 and 134)                    |
| Vega-Lite, canvas, with the layer that gives the notice on the series | 1250 (1233 and 1267)               | 1500 (1468 and 1800)                 |
| ECharts, SVG                                                          | 76 (65 and 84)                     | 100 (82 and 116)                     |
| Vega-Lite, SVG, interpreter                                           | 283 (266 and 286)                  | 341 (315 and 367)                    |

The free run was made before moving the ECharts notice to `richText`, which does not enter the drawing.

### Interaction and keyboard (`measure interaction`)

With Playwright's cursor and keyboard; "changes" compares the image of the chart before and after.

| Check                                                  | ECharts                    | Vega-Lite                                               |
| ------------------------------------------------------ | -------------------------- | ------------------------------------------------------- |
| Notice on hovering, out of 12                          | 12                         | 11 (without it the 50,000 series, because of the above) |
| Zoom with the wheel: line, scatter and long series     | yes                        | yes                                                     |
| Select an area in the scatter                          | yes (a button of the tool) | yes (drag with Shift, without a visible button)         |
| Select a bar with a click                              | yes                        | yes                                                     |
| Tab stops inside the charts                            | 0                          | 0                                                       |
| Charts that respond to tab, arrows, `+`, `-` and Enter | 0                          | 0                                                       |

Neither gives keyboard on its own. The legend filters or highlights on click in both, not measured.

### Accessibility (`measure a11y`)

With what each one does on its own (in ECharts, with its `aria` component on; in Vega, with the description of
each chart). The last column comes from the tree Chromium delivers to assistive technologies, without loose
texts. It was not tried with a screen reader.

| Candidate | Drawing | Charts with a description | `aria-label` labels | Named nodes in the tree |
| --------- | ------- | ------------------------- | ------------------- | ----------------------- |
| ECharts   | canvas  | 12                        | 12                  | 12                      |
| Vega-Lite | canvas  | 12                        | 12                  | 12                      |
| ECharts   | SVG     | 12                        | 12                  | 12                      |
| Vega-Lite | SVG     | 12                        | 5369                | 5499                    |

Of the 5,369 labels of Vega in SVG, 5,000 are the points of the scatter; the other 369 are spread among the
twelve charts, with their axes and legends.

ECharts builds its description by itself, with the data: it is long and reads badly in Spanish («los datos para
1 son 0, 121.3»). Vega's is the text it is given; in SVG it adds each mark, axis and legend.

### Export to image (`measure export`)

In both, with canvas and with SVG on screen, the 12 PNGs and the 12 SVGs open as images. Vega brings it with one
call for each format. ECharts delivers the format of the drawing on screen; for the other one, the layer draws a
copy.

### The theme (`measure theme`)

| Candidate | Change with another theme | At rest, without outside colors | With the cursor and the notice |
| --------- | ------------------------- | ------------------------------- | ------------------------------ |
| ECharts   | 12 of 12                  | 12 of 12                        | 11 of 12                       |
| Vega-Lite | 12 of 12                  | 12 of 12                        | 12 of 12                       |

The two mix the continuous scale differently: ECharts in RGB and Vega, by default, in HCL. That is why Vega's
heatmap looks more violet with the same two ends. It is not a theme difference, and Vega admits being asked for
RGB.

"Inside the theme" is the color of a token (with any transparency), a point of the continuous scale mixed as the
library does it and, in ECharts, the lightening it computes over a series color on hovering: it belongs to the
theme but is not one of its values. The one that fails is the ECharts heatmap: the cell under the cursor is
lightened from an intermediate color and carries a white border and black shadow, even with the border asked for
in the theme. The measure also looks at the shadow of the filters.

To get to this, each one had to be told, in its theme: in ECharts, the filled symbol (the default one fills with
white), the out-of-range colors of the scale and the notice without shadow (the default one is black and fixed;
the theme brings no shadows); in Vega, the selection rectangle (fixed dark gray by default) and the colors of
the notice, which it does not take from the configuration.

A color in `oklch()`, mixed between red and blue:

| Input                                 | ECharts                | Vega                                       |
| ------------------------------------- | ---------------------- | ------------------------------------------ |
| Without converting                    | fails with `TypeError` | returns `oklch(0.54 0.285 146.6)`, a green |
| Converted to hexadecimal by the layer | purple, correct        | purple, correct                            |

### The app's content policy (`measure csp`)

| Variant                                                | Drawn | With notice | Violations                                                       |
| ------------------------------------------------------ | ----- | ----------- | ---------------------------------------------------------------- |
| ECharts with its HTML notice, the default one          | 12    | 12          | 214 (`style-src-attr`): comes out without color marks or columns |
| ECharts with `richText`, like the gallery              | 12    | 12          | 0                                                                |
| Vega-Lite with interpreter and notice with file styles | 12    | 11          | 0                                                                |
| Vega-Lite with compiled expressions                    | 0     | 0           | 12 (`script-src eval`): does not draw                            |

### Health of each project (24-Nov-2026)

Commands: `npm view <paquete> version license time --json`, `gh api repos/<repo>` and
`gh api "repos/<repo>/commits?since=2026-08-26T00:00:00Z&per_page=100"`. "Stable in 12 months" counts the
versions without a suffix published since 24-Nov-2025; the authors are the distinct ones of those commits on the
main branch, without robot accounts.

| Package          | Latest version      | License      | Stable in 12 months |
| ---------------- | ------------------- | ------------ | ------------------- |
| echarts          | 6.1.0 (19-May-2026) | Apache-2.0   | 1                   |
| vega             | 6.4.0 (14-Aug-2026) | BSD-3-Clause | 4                   |
| vega-lite        | 6.5.0 (8-Oct-2026)  | BSD-3-Clause | 3                   |
| vega-interpreter | 2.3.2 (14-Aug-2026) | BSD-3-Clause | 3                   |
| vega-tooltip     | 1.1.0 (18-Sep-2025) | BSD-3-Clause | 0                   |

| Repository     | Last change | Commits in 90 days | Authors in 90 days | Open issues and PRs | Stars  |
| -------------- | ----------- | ------------------ | ------------------ | ------------------- | ------ |
| apache/echarts | 13-Oct-2026 | 13                 | 2                  | 1475                | 67,789 |
| vega/vega      | 24-Nov-2026 | 36                 | 10                 | 507                 | 12,051 |
| vega/vega-lite | 24-Nov-2026 | 31                 | 5                  | 837                 | 5,563  |

None is archived. `pnpm check:supply` stays green with the five: without high or critical advisories and without
licenses outside the list.

### What it cost to make the twelve in each one

It can be seen in `src/echarts/options.ts` and `src/vega/specs.ts`.

- **ECharts:** the twelve are types or combinations it already brings. By hand: the place of the legend on a
  narrow screen (it does not compute it by itself) and asking for the filled symbol (the default one is a circle
  with a fixed white fill).
- **Vega-Lite:** it has no funnel: they are bars from `x` to `x2`, with the place of the labels reserved in the
  scale. The notice that joins the series asks for a layer with `pivot` and a rule. The order of the stacking,
  the sparkline (the area is born at zero) and the double axis ask to be told. Once done, it looks even.

### What was not measured

Touch gestures (pinch to zoom), a real screen reader, the delay of the notice and of zooming with 50,000 points,
and other browsers. The measures are in Chromium.

## Recommendation (proposal)

**Proposal: ECharts for the catalog charts.** The declarative grammar of the charts the agent writes (the second
half of the plan's hypothesis) is another decision: it is taken when it is built, and Vega-Lite is still the
candidate.

Reasons:

1. **It draws 50,000 points some four times faster** in the configuration the app admits: 67 ms against 283 ms.
   Vega gets down to 100 ms only by compiling expressions, which the policy forbids.
2. **The notice with 50,000 points comes without work.** In Vega-Lite, with the tested pattern (a layer of
   invisible points with selection of the nearest), the drawing goes up to 1.25 s. It is the cost of that
   pattern: no cheaper one was tried and it is not a proven limit of the library.
3. **It weighs somewhat less** if Vega-Lite compiles in the browser: 243 against 277 kB with gzip. If the
   specification were compiled on the server, Vega would be at 195 kB.
4. It brings the funnel and the multi-series notice without building them.

What is lost, and weighs against:

- **Accessibility in SVG:** Vega labels each mark, axis and legend (5,369 labels in the twelve). ECharts gives
  one description per chart, long and badly worded in Spanish («los datos para 1 son 0, 121.3»). On canvas they
  are even. Neither gives keyboard.
- **Maintenance:** in 90 days, ECharts had 2 authors and a single stable version in 12 months; Vega, 10 authors
  and four versions.
- **Content policy:** ECharts' default HTML notice loses its format in the app. With `richText` it looks fine,
  but the notice stops being HTML: custom content is written in the library's text format. What happens with an
  HTML notice without `style` attributes was not tested.
- **Theme:** with the cursor on top, one chart (the heatmap) shows colors that are not of the theme.

If what weighs most is that the catalog can be read by a screen reader without work of one's own, the reasonable
choice is Vega-Lite, and the price is the drawing time and building the funnel and the notices by hand.

## What is assumed, and what happens if it fails

- That the times of this machine rank the candidates the same on people's machines. If not, reason 1 weighs
  less; no data is lost.
- The component list (`scripts/sbom.mjs`) reads the whole `pnpm-lock.yaml`, so the candidate libraries show up
  in that of the image even though the app does not carry them. The image's build stage downloads them too. The
  same happens today with the testing tools.

## For the tasks that follow

- **Task 2 (the layer):** deliver the colors in hexadecimal. The theme admits `oklch()`, and on mixing without
  converting, ECharts fails with an error and Vega returns a green between red and blue (`src/colors.ts`
  converts).
- With ECharts: `renderMode: "richText"`, `line.symbol: "circle"` and the notice without shadow in the theme, and
  the lightening on hovering comes out of the mark's color (in the heatmap, besides, it has to be set per
  series).
- With Vega: `vega-interpreter` always, `vega-tooltip` without its styles and with the colors set from the
  chart's theme (the notice hangs from the page body), and the selection with its color in the configuration.
- Neither gives keyboard: the layer or the widget have to add it, together with the data table as an alternative
  and, with ECharts, a description of its own.
- **Task 24:** the theme is missing the sequential and diverging palettes, axes, grid, notice and chart
  typeface. The test has no diverging chart.
- When one is chosen, the candidate that loses leaves `apps/chart-gallery` and the lockfile, or the whole gallery
  if it has already served.

## Note of 25-Nov-2026

The theme now has the sequential and diverging palettes, axes, grid, notice and chart typeface, and
`chartTheme` delivers them resolved. The gallery reads `factoryTheme`; `defaultThemeTokensV1` remained as the
fixed snapshot of version 1: ADR 0141.
