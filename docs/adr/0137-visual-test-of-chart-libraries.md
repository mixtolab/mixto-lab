# 0137. Visual test of chart libraries: ECharts and Vega-Lite

Phase and task: F2 · 1

Date: 2026-11-24. Status: accepted, reviewed (boundary F2-1). F2 task 1 (N3).

**Library decision: ECharts** for the catalog charts (the team, 24-Nov-2026, on the proposal below). The
declarative grammar for agent-written charts is still open (see "Recommendation").

## How to look at it

From the repository root, after `pnpm install --frozen-lockfile`:

| What for            | Command                                                | What it leaves                                                                    |
| ------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Open the gallery    | `pnpm --filter @mixto/chart-gallery gallery`           | Builds the site, serves it on a free port and says the address                    |
| Only build the site | `pnpm --filter @mixto/chart-gallery build`             | `apps/chart-gallery/dist/site/` with its `index.html`; also opens on double click |
| Captures (96)       | `pnpm --filter @mixto/chart-gallery captures`          | `apps/chart-gallery/dist/site/captures/`, with its `index.html`                   |
| Measures            | `pnpm --filter @mixto/chart-gallery measure [nombres]` | The tables below and their data in `apps/chart-gallery/dist/measures/`            |

Captures and measurements use Playwright 1.63.0's Chromium
(`pnpm --filter @mixto/chart-gallery exec playwright install chromium` if missing). The captures are
each candidate's twelve charts on desktop (1280 × 800) and phone (390 × 844, double density), light and
dark: 12 × 2 × 2 × 2. Chart 12 is dark in both modes.

The gallery switches mode, language, renderer (canvas or SVG) and style: **factory theme** or **library
default**. Visual quality is judged by eye, by the team.

## What was decided about the test

1. **The gallery is a separate package, `apps/chart-gallery`.** No product package declares or imports
   it (`src/apart.test.ts` checks). The image copies only the built app, so it is excluded. It lives in
   `apps/` so the same checks cover it (lint, `check:deps`, `check:supply`, `check:agnostic`, turbo and
   the gate). The built site and captures are not committed: a command produces them.
2. **Two candidates, no third.** Observable Plot has no built-in zoom or selection; uPlot only covers
   axis series, not donut, funnel or heatmap; Chart.js has no funnel or heatmap without third-party
   extensions. There is no written reason to think any wins. That is what is known about them, not
   measured here.
3. **Same data** from a seeded generator (`src/data.ts`), texts from its own Spanish and English
   dictionary.
4. **The theme comes from `@mixto/core`'s factory theme.** The build reads it, passes it through its
   versioned document and bundles it. `src/tokens.ts` builds the chart tokens; each library's style
   (`src/echarts/theme.ts`, `src/vega/config.ts`) uses only those, and the twelve charts' options carry
   no colors.
5. **What today's theme lacks is derived from its other tokens:** axes from `mutedForeground`, grid from
   `border`, tooltip from `surface`, `surfaceForeground` and `border`, continuous scale from `muted` to
   `chart1`, and the interface typeface. No token added: it is a saved document, task 24's.
6. **Each candidate is measured as it could ship**, under the app's content policy (ADR 0058: no `eval`
   or inline styles). Vega uses `vega-interpreter`, without which it does not draw. ECharts draws its
   tooltip inside the chart (`renderMode: "richText"`), since its HTML tooltip loses formatting. The
   policy is copied into `scripts/csp.ts`: nothing imports the app. If the app's changes, the copy goes
   stale and only this measurement is wrong.

These are **proposals**, not requested by the plan: measuring each candidate under the app's content
policy, converting `oklch()` colors to hexadecimal, the "library default" gallery switch, not committing
the site or captures, and the test `src/apart.test.ts`.

## That every color comes from the theme

- `src/theme-only.test.ts`: no gallery file writes a color; each candidate's style, with the factory
  theme and an absurd-colored one, uses only that theme's colors; specifications carry no colors;
  changing `chart1` changes both styles.
- In the browser (`measure theme`): the gallery opens with an absurd theme injected before load, without
  touching code, and the vector drawing's colors are collected, at rest and with the tooltip open.

Run: the externally injected absurd theme and the unit test changing `chart1`. Since the build reads
`defaultThemeTokensV1`, a change in `packages/core/src/theme.ts` reaches the gallery on rebuild; that
follows from the code and was not tried by editing that file.

## The measures

Measurement machine: Apple M4 Pro, 12 cores, 24 GB, macOS (darwin 25.5.0 arm64), headless Chromium
153.0.8010.12, Node 24.22.3.

Each table comes out of `pnpm --filter @mixto/chart-gallery measure <nombre>`; without a name, all are
produced.

### Weight it adds to the browser (`measure weight`)

Bundled with the same esbuild 0.25.12, minified; thousands of bytes. Excludes each chart's options and
the page.

| Candidate                                                          | Uncompressed | gzip -9 | brotli |
| ------------------------------------------------------------------ | ------------ | ------- | ------ |
| ECharts (modules of the twelve charts, canvas and SVG, `aria`)     | 714          | 243     | 204    |
| Vega-Lite in the browser (vega, vega-lite, interpreter and notice) | 804          | 277     | 236    |
| Only Vega, if the specification is compiled on the server          | 548          | 195     | 166    |

The third row is a weight, not a tested path: the gallery compiles in the browser.

The app's initial load does not change. The app was built twice, `main` without and with this branch,
with `pnpm turbo run build --filter=@mixto/web --force`, summing each route's first-load files listed in
`.next/diagnostics/route-bundle-stats.json`. Uncompressed they are byte-identical on all 21 routes; with
gzip -9, 7 are equal and 14 differ by 3 bytes or less. No file in `.next/static` or
`.next/standalone/apps` names `echarts`, `vega` or `zrender` as a word, and the built app carries none
of those packages.

### Drawing with 50,000 points (`measure draw`)

Median of 10 runs in milliseconds, each on a fresh page, from requesting the drawing until two frames
after the library's finished event (including building the style and, in Vega-Lite, compiling; reading a
pixel forces the canvas to finish). Variants alternate. The two frames impose a floor of about 17 to 33
ms. Figures fall on frame multiples: resolution is about 17 ms, and variants closer than that (like
ECharts with and without `lttb`) are indistinguishable. Two runs: idle machine (load 3.6) and with other
jobs (load 56 to 49, already on the final code). The first is the reference; the second shows the ratio
holds.

| Variant                                                               | Free: median (minimum and maximum) | Loaded: median (minimum and maximum) |
| --------------------------------------------------------------------- | ---------------------------------- | ------------------------------------ |
| **ECharts, canvas, without downsampling**                             | **67** (64 and 67)                 | 84 (82 and 117)                      |
| **Vega-Lite, canvas, interpreter**                                    | **283** (282 and 286)              | 334 (332 and 352)                    |
| ECharts, canvas, with its `lttb` downsampling                         | 67 (65 and 69)                     | 86 (68 and 102)                      |
| Vega-Lite, canvas, compiled expressions (asks for `unsafe-eval`)      | 100 (98 and 102)                   | 133 (115 and 134)                    |
| Vega-Lite, canvas, with the layer that gives the notice on the series | 1250 (1233 and 1267)               | 1500 (1468 and 1800)                 |
| ECharts, SVG                                                          | 76 (65 and 84)                     | 100 (82 and 116)                     |
| Vega-Lite, SVG, interpreter                                           | 283 (266 and 286)                  | 341 (315 and 367)                    |

The idle run predates moving the ECharts tooltip to `richText`, which does not affect drawing.

### Interaction and keyboard (`measure interaction`)

With Playwright's cursor and keyboard; "changes" compares chart images before and after.

| Check                                                  | ECharts                    | Vega-Lite                                               |
| ------------------------------------------------------ | -------------------------- | ------------------------------------------------------- |
| Notice on hovering, out of 12                          | 12                         | 11 (without it the 50,000 series, because of the above) |
| Zoom with the wheel: line, scatter and long series     | yes                        | yes                                                     |
| Select an area in the scatter                          | yes (a button of the tool) | yes (drag with Shift, without a visible button)         |
| Select a bar with a click                              | yes                        | yes                                                     |
| Tab stops inside the charts                            | 0                          | 0                                                       |
| Charts that respond to tab, arrows, `+`, `-` and Enter | 0                          | 0                                                       |

Neither provides keyboard support on its own. Both legends filter or highlight on click (not measured).

### Accessibility (`measure a11y`)

With each one's built-in behavior (ECharts with its `aria` component on; Vega with each chart's
description). The last column comes from Chromium's accessibility tree, excluding bare text. Not tried
with a screen reader.

| Candidate | Drawing | Charts with a description | `aria-label` labels | Named nodes in the tree |
| --------- | ------- | ------------------------- | ------------------- | ----------------------- |
| ECharts   | canvas  | 12                        | 12                  | 12                      |
| Vega-Lite | canvas  | 12                        | 12                  | 12                      |
| ECharts   | SVG     | 12                        | 12                  | 12                      |
| Vega-Lite | SVG     | 12                        | 5369                | 5499                    |

Of Vega's 5,369 SVG labels, 5,000 are scatter points; the other 369 are spread across the twelve charts'
axes and legends.

ECharts builds its own description from the data: long and awkward in Spanish («los datos para 1 son 0,
121.3»). Vega's is the given text; in SVG it adds each mark, axis and legend.

### Export to image (`measure export`)

In both, with canvas or SVG on screen, all 12 PNGs and 12 SVGs open as images. Vega provides each format
with one call. ECharts exports the on-screen renderer's format; for the other, the layer draws a copy.

### The theme (`measure theme`)

| Candidate | Change with another theme | At rest, without outside colors | With the cursor and the notice |
| --------- | ------------------------- | ------------------------------- | ------------------------------ |
| ECharts   | 12 of 12                  | 12 of 12                        | 11 of 12                       |
| Vega-Lite | 12 of 12                  | 12 of 12                        | 12 of 12                       |

They mix the continuous scale differently: ECharts in RGB, Vega by default in HCL. So Vega's heatmap
looks more violet with the same ends. Not a theme difference, and Vega can be told to use RGB.

"Inside the theme" means a token color (at any transparency), a continuous-scale point mixed as the
library does and, in ECharts, the hover lightening it computes over a series color: theme-derived but
not a theme value. The one failure is the ECharts heatmap: the hovered cell is lightened from an
intermediate color and gets a white border and black shadow, even with the theme's border requested. The
measurement also checks filter shadows.

To get there, each needed theme settings: in ECharts, the filled symbol (the default fills white), the
scale's out-of-range colors and a shadowless tooltip (the default shadow is black and fixed; the theme
has no shadows); in Vega, the selection rectangle (fixed dark gray by default) and tooltip colors, which
it does not take from configuration.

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
`gh api "repos/<repo>/commits?since=2026-08-26T00:00:00Z&per_page=100"`. "Stable in 12 months" counts
unsuffixed versions published since 24-Nov-2025; authors are the distinct ones in those main-branch
commits, excluding bots.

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

None is archived. `pnpm check:supply` stays green with all five: no high or critical advisories, no
licenses outside the list.

### What it cost to make the twelve in each one

See `src/echarts/options.ts` and `src/vega/specs.ts`.

- **ECharts:** all twelve are built-in types or combinations. By hand: legend placement on narrow
  screens (not computed automatically) and requesting the filled symbol (the default is a circle with
  fixed white fill).
- **Vega-Lite:** it has no funnel: bars from `x` to `x2`, with label space reserved in the scale. The
  series-joining tooltip needs a layer with `pivot` and a rule. Stacking order, sparkline (area starting
  at zero) and dual axis must be specified. Once done, it looks consistent.

### What was not measured

Touch gestures (pinch zoom), a real screen reader, tooltip and zoom latency at 50,000 points, and other
browsers. Measurements are Chromium only.

## Recommendation (proposal)

**Proposal: ECharts for the catalog charts.** The declarative grammar for agent-written charts (the
second half of the plan's hypothesis) is a separate decision, taken when built; Vega-Lite remains the
candidate.

Reasons:

1. **It draws 50,000 points about four times faster** in the configuration the app allows: 67 ms vs 283
   ms. Vega reaches 100 ms only by compiling expressions, which the policy forbids.
2. **The 50,000-point tooltip comes for free.** In Vega-Lite, with the tested pattern (a layer of
   invisible points with nearest selection), drawing rises to 1.25 s. That is the pattern's cost: no
   cheaper one was tried, and it is not a proven library limit.
3. **It is somewhat lighter** if Vega-Lite compiles in the browser: 243 vs 277 kB gzipped. Compiling the
   specification server-side, Vega would be 195 kB.
4. Funnel and multi-series tooltip come built in.

What is lost, weighing against:

- **Accessibility in SVG:** Vega labels each mark, axis and legend (5,369 across the twelve). ECharts
  gives one description per chart, long and poorly worded in Spanish («los datos para 1 son 0, 121.3»).
  On canvas they are even. Neither offers keyboard support.
- **Maintenance:** in 90 days, ECharts had 2 authors and a single stable version in 12 months; Vega, 10 authors
  and four versions.
- **Content policy:** ECharts' default HTML tooltip loses its formatting in the app. With `richText` it
  looks fine, but the tooltip stops being HTML: custom content uses the library's text format. An HTML
  tooltip without `style` attributes was not tested.
- **Theme:** on hover, one chart (the heatmap) shows non-theme colors.

If screen-reader support without extra work matters most, Vega-Lite is the reasonable choice, at the
price of drawing time and hand-building the funnel and tooltips.

## What is assumed, and what happens if it fails

- That this machine's timings rank the candidates the same on users' machines. If not, reason 1 weighs
  less; no data is lost.
- The component list (`scripts/sbom.mjs`) reads all of `pnpm-lock.yaml`, so candidate libraries appear
  in the image's list although the app does not include them. The image's build stage downloads them
  too. Testing tools already do the same.

## For the tasks that follow

- **Task 2 (the layer):** deliver colors in hexadecimal. The theme allows `oklch()`, and mixing without
  converting makes ECharts throw and Vega return a green between red and blue (`src/colors.ts`
  converts).
- With ECharts: `renderMode: "richText"`, `line.symbol: "circle"` and a shadowless tooltip in the theme;
  hover lightening derives from the mark's color (the heatmap also needs it per series).
- With Vega: always `vega-interpreter`, `vega-tooltip` without its styles and with colors from the chart
  theme (the tooltip hangs off the page body), and the selection color in the configuration.
- Neither provides keyboard support: the layer or widget must add it, with the data table as an
  alternative and, with ECharts, its own description.
- **Task 24:** the theme lacks sequential and diverging palettes, axes, grid, tooltip and chart
  typeface. The test has no diverging chart.
- Once chosen, the losing candidate leaves `apps/chart-gallery` and the lockfile, or the whole gallery
  goes if it has served its purpose.

## Note of 25-Nov-2026

The theme now has sequential and diverging palettes, axes, grid, tooltip and chart typeface, which
`chartTheme` delivers resolved. The gallery reads `factoryTheme`; `defaultThemeTokensV1` remains as
version 1's fixed snapshot: ADR 0141.
