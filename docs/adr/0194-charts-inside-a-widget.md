# 0194. Charts inside a widget: the theme arrives through the common piece and the layer adds marks and five modules

Phase and task: F2 14 and 15

Date: 2026-11-27. Status: accepted, reviewed. Base PR of F2 tasks 14 and 15,
asked for by the orchestrator on 27-Nov-2026. It touches no sensitive paths: it changes `packages/charts/src/`,
`packages/widgets-kit/src/`, four files of `apps/web/src/` (those of the chart theme),
`apps/web/package.json` and `pnpm-lock.yaml`. No migrations. The widget contract
(`WidgetViewProps`) does not change.

## What was missing

The widgets with axes (tasks 13 to 18) draw with the chart layer (ADR 0142). Two things
prevented it:

1. **The theme did not reach a widget.** `createChart` asks for the active theme. The widget contract
   does not bring it, and the context that delivers it, the mode rule and the `Chart` component lived in
   `apps/web`, which nobody imports. ADR 0173 had left it open.
2. **The layer was not enough.** An option cannot write style, and the dotted projection, the base
   of a waterfall and a band without fill can only be expressed with style in the library. Nor were
   the marks over a series or the modules the two tasks ask for registered.

## Decision

### 1. The theme arrives by context, from the common piece

It is the mechanism of ADR 0142 (point 8), without duplicating anything. These move to `@mixto/widgets-kit`:

| Entry                             | What it brings                                                               |
| --------------------------------- | ---------------------------------------------------------------------------- |
| `@mixto/widgets-kit/chart-tokens` | `ChartTokens` (the context) and `ChartThemeProvider`. It only imports React. |
| `@mixto/widgets-kit/chart-theme`  | `useChartTheme`, `effectiveMode` and `DARK_QUERY` (the mode rule).           |
| `@mixto/widgets-kit/chart`        | `ChartCanvas`, `useChartValues`, `chartLanguage` and `WidgetChart`.          |
| `@mixto/widgets-kit/legend`       | `ChartLegend`, `PALETTE_FILLS` and `paletteFill`.                            |

The app imports them from there: the workspace shell (`w/[slug]/layout.tsx`) mounts
`ChartThemeProvider`, and `components/charts/chart.tsx` and `chart-format.tsx` use `ChartCanvas` and
`useChartValues`. `components/charts/chart-theme-provider.tsx`,
`components/charts/chart-theme.tsx` and `lib/chart-mode.ts` are deleted. `apps/web` declares
`@mixto/widgets-kit`, and the piece declares `@mixto/charts`.

**Why three entries and not one.** The shell is in the initial load of all screens
(ADR 0166): `chart-tokens` only brings the context, so no screen loads the layer or what
builds the theme if it does not draw a chart.

**Why not read the already compiled `--mx-*` variables.** It did not touch the app, but it tied a package to
the names and units of the CSS that `apps/web/src/lib/theme-css.ts` writes, and asked for watching the
theme tag to learn of a change. The context already tells.

**The mode rule is still compared with the theme stylesheet.** `apps/web/src/lib/chart-mode.test.ts`
compares `effectiveMode` (now in the piece) with the selectors of `themeCss` (in the app).

### 2. `WidgetChart`: the chart of a widget

```tsx
<WidgetChart option={option} label={t("label")} locale={props.locale} format={props.format} />;
```

- **Without a title in sight**: that of the cell is put by the viewer. `label` is the accessible name of the
  figure.
- **It fills the cell and asks it for no height** (design rule 7 of ADR 0173): the figure is
  `relative min-h-32 min-w-0 flex-1` and the drawing goes in an `absolute inset-0` box. The minimum height
  is 32 theme space units.
- **The values come out of `props.format`**, not of the app context: `useChartValues` builds the
  formatter with the language, the zone, the currency and the first day of the week of the workspace.
- **The language of what the layer writes** is that of the screen (`props.locale`). The layer knows `es`
  and `en`; another language is drawn in `es`.

`ChartLegend` is the legend in HTML: each whole name (`PART_NAME`) with the swatch of its color.
The fills go by index in the order of the categorical palette and start again when it runs out,
like the layer; `legend.test.tsx` compares them with `CHART_CATEGORICAL_TOKENS`. It is fixed: it does not turn series
on or off.

### 3. What an option declares and the layer draws

An option still cannot write style. It says **what it is**, with a yes or no, and
`packages/charts/src/declared.ts` puts the how. What the label of a mark says (the value, the
share or the name) and the stack drawn in parts belong to ADR 0204:

| Declaration                        | Where it holds                            | What the layer draws                                                                                                                   |
| ---------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `series[i].projected: true`        | A line                                    | Dotted stroke. With the same `name` as the series it continues, it carries its color.                                                  |
| `series[i].spacer: true`           | Stacked bars (`stack`) and without `name` | It is not painted, does not respond to the cursor and does not come out in the tooltip, the legend or the summary for a screen reader. |
| `series[i].markArea.filled: false` | The band of a series                      | The band is not filled and leaves only its name.                                                                                       |

`checkChartOption` rejects a declaration out of its place or one that is not a yes or no (except
`labelShows`, which is one of three, ADR 0204).

**The base of a waterfall is not named.** The summary for a screen reader is built by the library
walking all the series. While it builds it, the model walks only those that are named
(`spoken-values.ts`), and afterwards sees them all again.

### 4. The marks over a series

`markLine`, `markArea` and `markPoint` are registered. They go with the library's form, without style:

- **Reference lines** (`markLine`): a fixed value (`{ yAxis: 7 }`, `{ xAxis: "Tres" }`) or a
  calculation (`{ type: "average" }`, `"median"`, `"min"`, `"max"`).
- **Reference bands and areas** (`markArea`): two corners, with `xAxis`, `yAxis` or `coord`.
- **Annotations** (`markPoint`): a point with `coord` or a calculation.

The style comes from the theme: they are support and not data, so they go in the colors of the axes. The label
is written by the layer: the name the option gave the mark and, if it comes from a value, that value with
the form of the axis it crosses or with that of the series. A band says only its name.

A line is drawn at its exact value: the library places it rounded to two decimals
(`precision: 2` by default), and with a rate (an average of 1.533%) it fell on the 2% tick or outside
the axis. The layer puts `precision: 20` on each `markLine`; the option cannot bring `precision`.
The text is written by the layer, according to where the value comes from. That is not guessed by the number: the
widget knows whether the line was put by the person (a value by hand) or comes from a calculation of its own (an
average), and declares it in each fixed value of a line or of an annotation with
`valueIs: "entered"` or `valueIs: "computed"`. `checkChartOption` rejects a fixed value (`xAxis`,
`yAxis`) without the declaration, the declaration elsewhere or with another value, and the declaration on a
mark the library computes (`type: "average"`), which is always a calculation. What is put by hand is
written as the person put it, in the format of the column; what is computed, rounded like the
pointer, to two decimals more than the axis ticks. The declaration does not reach the library
(`declared.ts`). The scatter puts it by its line option: `value` is by hand; `average` and
`median`, a calculation. The series widgets (line and area, bars, combined; `seriesOption` in
`widgets-kit`) put it the same way: a `kind: "value"` reference line was written by the person in the
options and is `entered`; the calculated ones (`average`, `median`, `min`, `max`) go as `type`, which the
library computes, and declare nothing. The projection is a series and not a mark. The bands
(`markArea`) only say their name, so they declare nothing (the declaration there is rejected). The
annotations of those widgets are points at `coord`, over the value of a data item, and their label says
only the name: there is no fixed value to write. It was the doubtful case and it was decided by the rule
above, which is about how a fixed value is written: `checkChartOption` also rejects `valueIs` on
a data item of `markLine` or `markPoint` without `xAxis` or `yAxis`, because it would declare something nobody reads.
The saved option of those widgets does not change (the declaration comes from `kind` on drawing), so
they stay at their version 1. «las marcas de la línea», «de las barras» and «del combinado»
(`component.test.tsx` of each widget) test it, which fail without the declaration, and the case of `coord` in
«un valor fijo dice si lo puso una persona o sale de una cuenta». «una línea de referencia se dibuja en su valor exacto»
(`exact-values.test.ts`) tests it, which looks at the height where the line is drawn against that of the value on the axis,
and «lo que decide cómo se escribe es lo que declara la marca, no el largo del valor», with the same
1.234567 written whole by hand and as 1.235 computed; and «un valor fijo dice si lo puso una persona
o sale de una cuenta» (`declared.test.ts`), which fails without the declaration.

In the ninth round the layer decided it by length (up to six figures it was written whole). It was
guessing: a value by hand with seven figures came out rounded and a calculation that gave a short one came out as
entered. It was changed in the tenth round. The marks do not
respond to the cursor or open a tooltip: what they say goes in their label, which does not depend on hovering the
cursor.

### 5. Five more modules

`boxplot`, `radar`, `treemap`, `sankey` and `tree` enter `CHART_SERIES_TYPES`, each one with its
sample in `testing/fixtures.ts`. The tests of the drawing and of the written values walk that
list, so each module is looked at at rest, highlighted, with the tooltip and with the cursor over it.

| Module    | What had to be solved                                                                                                                                                                                                                                                                 |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `boxplot` | The box goes in the background color and the border, in that of the series. The factory names of its five values go in fixed English: the option brings them in `dimensions` (that of the category and the five), and without them it is rejected.                                    |
| `radar`   | It goes without symbols unless the option asks for a filled shape; the stage of `series-colors.ts` keeps its color on highlighting (also for the symbols). The label of each value goes over its symbol and is written with the form of the series; without a symbol, it is rejected. |
| `treemap` | The label is the name and the value, with the form of the series. Border and gap, of the background. The name of a group goes over its frame, which grows with the theme type. The option can turn off `breadcrumb`, `roam` and `nodeClick`.                                          |
| `sankey`  | The library paints each node with a mix of palette colors according to its value. Now each node takes a palette color by its order. Each flow carries the color of the node it comes from.                                                                                            |
| `tree`    | The label is the name and, if it has one, the value. The library does not open the tooltip of a node by index: the test opens it with the cursor.                                                                                                                                     |

Three more changes that came out of there:

- **The label over a data color carries its own background.** That of a heat map cell and
  that of a treemap rectangle go over a box of the page background color. They read over
  any color of the palette and at both ends of the scale, in light and in dark. It changes
  how the label of the heat map that was already there looks.
- **Without motion, no series animates.** The treemap brings animation turned on
  in the series, and that won over what the whole option said.
- **The highlighting of a radar keeps its color**, with a stage like that of the lines.

## What is assumed, and what happens if it fails

- **The library shares out the palette by series name.** That is why a projection with the same `name`
  carries the color of its series. `declared.test.ts` checks it («va punteada y con el color de la
  serie que continúa»). If a new version changes it, the test gives red; on screen the
  projection would come out in another color, without losing data.
- **Five internal pieces of the library (echarts 6.1.0).** The layer touches the color sharing of the
  sankey, the raw data of each radar shape, `eachSeries` and `getSeriesCount` of the model
  while the summary is built, the columns of the tooltip of a box and the order of the stages
  (`PRIORITY.VISUAL`). Each has its test over the drawing. If one changes on raising the version,
  it gives red there.
- **A widget outside a workspace has no theme.** `useChartTheme` throws
  `useChartTheme needs a ChartThemeProvider`. The viewer isolates the error in that cell (ADR 0166).

## Caps

There are no new queues, lists or caches in memory. `hiding` (`spoken-values.ts`) is a `WeakSet` that
keeps the model of a chart only between the two stages of the summary. There are no new waits: that of
the theme type is that of ADR 0142 (3 s).

## How it is checked

- `packages/charts/src/drawn.test.ts`: everything drawn comes from the theme, per module and per variant.
- `packages/charts/src/written-values.test.ts`: no figure drawn or said comes out without the format
  function.
- `packages/charts/src/declared.test.ts`: the declarations, the marks and what is proper to each module.
- `packages/widgets-kit/src/chart.test.tsx` and `legend.test.tsx`.
- `apps/web/src/lib/chart-mode.test.ts`: the mode rule against the theme stylesheet.

## Changes from the review

The own review (28-Nov-2026) fixed six things. The first two it found; the next
three were seen by task 14 in its screenshots; that of the radar, by the relay of the review.

- **A hollow or image symbol does not pass in a list.** The reference line carries its ends in a
  list, and the check of the symbol only looked at text: `["emptyCircle", "none"]` passed and drew
  a fixed white fill. `option.ts` checks each symbol of the list and also rejects the image one
  (`image://`, it brings its colors) and the one a function chooses. Test in `option.test.ts`.
- **The treemap label does not cover its rectangle.** The library stretches the box of the
  label to the whole rectangle, and its background covered it entirely. It carries an outline of the background color.
  `drawn.test.ts` measures the contrast of each label with what it has behind and that no label
  background cover the mark it names.
- **The canvas takes the background of its cell.** It took that of the page, and the cell is a card
  (`bg-card`): the drawing looked like a rectangle of another color. A chart is drawn on a canvas and
  does not see the class, so whoever paints the background declares the surface: `CHART_SURFACES` in
  `@mixto/core` (`page` and `card`, each with its background and its text color), `chartTheme(tokens, modo,
  superficie)`, and `ChartSurfaceProvider` in `@mixto/widgets-kit/chart-tokens`, which the cell
  (`widget-cell.tsx`) puts next to its class (`CELL_SURFACE`, `CELL_CLASS`). Without declaring, the page.
  Tests: `widget-cell.test.tsx` (the cell and its class say the same, and the chart inside
  takes the card), `chart.test.tsx` and `theme.test.ts`.
- **The layer fixes the grid.** The library's factory margins were left (15% on the left,
  65 px above, 80 px below): a gap under the drawing. The chart theme (`style.ts`) puts the
  grid at `ChartTheme.space` from the edge, which is the theme space unit, with the names of
  the axes inside (`outerBoundsMode: "same"`). An option can still give its grid (a
  composition with several).
- **The label of a reference line goes inside the drawing**, over the end of the line
  (`insideEndTop`). The factory one goes past the end, outside the grid, and the edge of the canvas
  cut it ("Meta 2…"). `option.ts` rejects `start` and `end` in the label of a line. On a
  vertical line the label goes along the line.
- **A radar can carry symbols, and with them the label of each value** (relay of the
  review). The layer rejected every symbol because the library lightens its fill on highlighting, but
  the stage of `series-colors.ts` already corrects it: with symbols, nothing drawn leaves the theme at
  rest, with the cursor over it or highlighted; without the stage lightened colors do appear. And without
  a symbol the library draws no value label, so the values of a radar were only
  read with the cursor (the phase asks that nothing depend on it). Now an option asks for a filled
  shape, `value-format.ts` writes the label with the form of the series, and `option.ts` rejects
  a label without a symbol (`series[i].label`), which before did not come out without warning. Tests:
  `declared.test.ts` and the variant «un radar con sus valores» of `drawn.test.ts`, red without the
  fix.
- `fit.test.ts` measures the boxes of what is drawn, text included: the drawing reaches two units from the
  edge and no text goes out (7 of its 9 cases red without the fix).

**What remains:** a chart with the library legend (`legend`) and without a grid of its own draws the
legend over the drawing, because the grid no longer leaves 65 px above. No widget of tasks 14 and
15 uses it (they use `ChartLegend`), and the app sample gives its grid. It goes as minor in the report of
the review, without a patch.

**Local control (28-Nov-2026).** With the new grid, the walk of the chart numbers
(`e2e/graficos-numeros.ts`) put the cursor at the center of the canvas expecting the third period,
and landed on the second: the labels of the amounts axis now go inside the canvas and push the drawing
to the right. With the factory margins (equal on both sides) the center of the canvas coincided
with that of the drawing by chance. The grid is fine; what the test assumed, not. The walk
notes where each text is painted (`graficos-textos.ts`) and puts the cursor over the label of the
period it reads, so it does not depend on the margins. Three tests of the review also pass with
main and are guards on purpose (that the new rejections not reject too much): they are declared in the
`compuerta` block of the PR.

## For the tasks that follow

- **A widget with a chart** declares `@mixto/widgets-kit` and builds a `ChartOption` with `useMemo`. It
  draws it with `WidgetChart`. It does not import `@mixto/charts` except its types, or the library.
- **The legend**, with `ChartLegend` and the names in the order of the series. If the widget uses the
  library legend, it does not put both.
- **A projection** is two series with the same `name`: the real one, and the projected one with
  `projected: true`, which starts at the last real point so that the stroke is not cut.
- **A waterfall** is two bar series with the same `stack`: the base, without a name and with
  `spacer: true`, and the one that is seen.
- **The quadrants of a scatter**: two `markLine` (`xAxis` and `yAxis`, or `type: "average"`) and
  a `markArea` with `filled: false` and `label.position` per quadrant.
- **A box plot** brings in `dimensions` the six names, from the widget language keys.
  The outliers go as a separate `scatter` series.
- **If a module or a declaration is missing**, it is added here (`lib.ts`, `option.ts`, `style.ts`,
  `declared.ts`) with its sample and its case, not in the widget.
- **Ideas, not defects:**
  - The sample screen (`settings/appearance/charts`) does not show the new modules.
  - `ChartLegend` does not turn series on or off. If needed, it is a state of the widget that builds the
    option without the turned-off series.
  - The diverging palette is still unused in `chartStyle` (ADR 0142).
