# 0193. Composition and relationship widgets: what each one reads, its caps and what it does not draw

Phase and task: F2 · 15

Date: 2026-11-27. Status: proposed, in another change. F2 task 15 (N3). It touches three sensitive
paths: `packages/widgets/src/view.ts`, `apps/web/src/server/query-run.ts` and
`apps/web/src/server/page-data.ts`. The three only add the label of columns that are already in the
result (point 10): they do not change which data goes out or to whom. It describes the first batch (donut, 100% bars, heat map, treemap and
scatter), with its component over the common chart of ADR 0194. The section "What is missing" says
what is left.

## What is built

The task is the two batches of the catalog (the internal record, "Catalog of F2 widgets"), in two
PRs (decision of the orchestrator, 27-Nov-2026):

| PR                          | Composition               | Relationship and distribution    |
| --------------------------- | ------------------------- | -------------------------------- |
| 1, "Part of another change" | Donut, treemap, 100% bars | Scatter with quadrants, heat map |
| 2, "Closes another change"  | Funnel, flow diagram      | Histogram, box plot, radar       |

The types of the first batch: `donut`, `treemap`, `percent-bars`, `scatter` and `heatmap`, each one
in its `packages/widget-<tipo>` with the mold of ADR 0173 and the common piece of 0184.

## Decision

### 1. Each widget reads its result into a model, apart from drawing it

Each package has `model.ts`: a pure function that receives the result (`WidgetResult`) and the
options that change the reading, and returns what is drawn and what is not. The component computes
nothing: it builds the chart option with the model. That way each rule below has its test without a
browser (`model.test.ts`).

### 2. The reading rules

| Widget         | What a part is                                                 | What is not drawn, and how it is said                                                                        |
| -------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `donut`        | A row; its share of the total is value / sum                   | What is not greater than zero (`skipped`): it has no size and does not enter the total                       |
| `treemap`      | A row; with two fields, group and part                         | Same as the donut                                                                                            |
| `percent-bars` | Category × series; repeated rows are **added**                 | A negative does not compose (`negatives`); a bar without a total is left empty                               |
| `scatter`      | A row with its two measures                                    | A row without one of the two (`skipped`); points past the cap (`hidden`)                                     |
| `heatmap`      | The crossing of column and row; repeated, **the first counts** | A row without a value (`skipped`), repeated crossing (`repeated`), columns and rows past the cap (`hidden…`) |

- **Adding or not what is repeated.** A composition is additive, so `percent-bars` adds. In the heat
  map the measure can be an average: adding would give a number that does not exist, so the first
  counts and the rest is counted in order to say it. The shape engine groups by the two dimensions, so
  a repeated crossing only arrives if the page was built without grouping.
- **The series of `percent-bars`** come out of the `series` slot (a dimension, with the first
  measure) or, without it, of each measure of `values`.
- **The quadrants of `scatter`** come out of a line per axis: average (by default), median or a
  value by hand, computed **over the points that are drawn**. A point on a line counts as
  above or to the right (`quadrantOf`). Without the two lines there are no quadrants.
- **Two values are the same part** only if they are of the same type and are written the same (`partKey`):
  `1` and `"1"` are different rows.
- **The values are kept as they arrived** (`raw`) next to the number they are drawn with: they are
  written from `raw`, without going through `Number` (ADR 0173, "What is assumed"). What is computed (a
  total, the sum of "Otros") is indeed a `Number`: with more than 15 digits it loses figures.

### 3. Caps: never is more drawn than the option says

| Widget         | Option (default; minimum–maximum)                    | On reaching the cap                                                         |
| -------------- | ---------------------------------------------------- | --------------------------------------------------------------------------- |
| `donut`        | `maxSlices` (6; 2–24)                                | What goes over is joined into one part, "Otros"                             |
| `treemap`      | `maxItems` (30; 2–200)                               | Same; with two levels, "Otros" is a group at the end                        |
| `percent-bars` | `maxCategories` (12; 2–50) and `maxSeries` (6; 2–12) | Bars and series that go over are added into "Otros"                         |
| `scatter`      | `maxPoints` (500; 10–2000) and `maxGroups` (6; 2–12) | The points that follow are not drawn and are counted; the groups are joined |
| `heatmap`      | `maxColumns` (31; 2–60) and `maxRows` (24; 2–40)     | Those that follow are not drawn and are counted                             |

The "rest" the shape engine already brings (`restRow`) is joined with what went over the cap and takes its
place: with it the cap is not exceeded either (`capParts(…, merged)`). Six series, six groups and six
parts by default because the theme palette has six colors: with more, they repeat.

The donut came out with eight parts (review of the contract, finding 5): the seventh took the color of the
first and, in the ring, they were stuck together; in the list there were two equal swatches. Two
paths were looked at. Sharing out the colors so that two neighbors do not repeat fixes the ring, but not the
list: with seven parts and six colors, two parts still have the same swatch and the color no longer
names a part. Lowering the default cap to what the palette gives fixes both things, and it is the
same rule the series and the groups already had. That goes: `maxSlices` by default is
`PALETTE_FILLS.length` (the colors of the palette, which `legend.test.tsx` compares with those of the theme),
with "Otros" included, and `model.test.ts` checks that with the default options no part
repeats a color, not even the last with the first. Whoever raises the cap by hand accepts repeated colors;
the list still says the name of each one. The schema `donut.v1.json` changed its default
value without a new version because the donut has not reached main: there is no page saved with
it.

### 4. What the common piece added

`@mixto/widgets-kit/parts` (new, with `parts.test.ts`), because the five use it: `slotColumn`,
`slotSize` and `cell` (reading a slot), `positive`, `partKey`, `capParts`, and the reading of options
that was missing in `choices` (`intOf`, `numberOf`, `textOf`, `written`).

A text of an option (`totalLabel`, the name of a quadrant) is saved as it arrives: the frozen
copy does not admit `trim()` (it is not a plain data, `freezeOptionRules`). An empty or all-blank
text counts as "no text" on drawing (`written`).

### 5. What was asked of the chart layer

It goes in the base PR of task 14 (ADR 0194), not here: the modules treemap, markLine and markArea (the
quadrants and their name), sankey, boxplot and radar; that the layer write with `valueFormat` the
labels of the tree and of the lines; the common legend in HTML; and `WidgetChart` without a visible title.
The size of the point by a third measure does not go: the why does not ask for it.

### 6. What the second round added to the common piece (29-Nov-2026)

- `@mixto/widgets-kit/chart-shape`: `chartShape(columna, forma, mayor)` gives the `valueFormat` of a
  measure for the layer, with the same rule as `writers.value` (it abbreviates on its own from a million and,
  abbreviated, drops the decimals of the column). `shapeOf` is the form of the column with a change
  on top. Task 14 has the same rule private in `series.ts` (branch `claude/f2-t14`): when
  both are in main, it is best that `series.ts` use this one.
- `ChartLegend` accepts `details`: what the widget says of each part (the donut, its value and its
  share of the total), in the same order as the names. Without `details` it is the earlier one.
- The option of each chart is built in the package's `chart.ts`, a pure function; its test passes it
  through `checkChartOption` of the layer (without style or formatters). That is why each widget declares
  `@mixto/charts`.

### 7. The options and the why of each default value (29-Nov-2026)

The caps go in point 3. What all those that write a value share (`format`,
`decimals`, `abbreviate`) goes by default as in ADR 0173: the form of the column, its
decimals and abbreviating from a million.

| Widget         | Option                                                  | Default             | Why                                                                                                        |
| -------------- | ------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------- |
| `donut`        | `shape` (`donut`, `pie`)                                | `donut`             | The hole leaves room for the total, which is the first thing asked of a split.                             |
| `donut`        | `showTotal`                                             | yes                 | Without the total, the parts do not say of how much they are.                                              |
| `donut`        | `totalLabel`                                            | no text             | "Total" holds; an own name only if the total is not understood on its own.                                 |
| `donut`        | `showLegend`                                            | yes                 | Color alone does not name a part, and the list is read without hovering.                                   |
| `donut`        | `legendValues` (`both`, `value`, `share`, `none`)       | `both`              | How much it is and how much it weighs are asked: both without hovering.                                    |
| `treemap`      | `labels` (`value`, `share`, `name`)                     | `value`             | Like a table: the value as it arrived. The share or only the name, through the layer (ADR 0204).           |
| `percent-bars` | `orientation` (`horizontal`, `vertical`)                | `horizontal`        | The names of the categories read whole across, also on phone.                                              |
| `percent-bars` | `showLegend`                                            | yes                 | The series are told apart only by color: they have to be named.                                            |
| `percent-bars` | `showLabels`                                            | no                  | In narrow segments the figure does not fit and covers the drawing; the tooltip says it.                    |
| `scatter`      | `xLine`, `yLine` (`average`, `median`, `value`, `none`) | `average`           | Above or below the average is the most common reading; the median and a value by hand are one change away. |
| `scatter`      | `xValue`, `yValue`                                      | no number           | They only serve with `value`.                                                                              |
| `scatter`      | `topRight`, `topLeft`, `bottomLeft`, `bottomRight`      | no name             | The name depends on what is measured; without one, the count uses the place ("Arriba a la derecha").       |
| `scatter`      | `showCounts`                                            | yes                 | How many fall in each quadrant is what the drawing asks, and points cannot be counted by eye.              |
| `scatter`      | `showLegend`                                            | yes                 | Only with the `group` slot: one color per group needs its name.                                            |
| `scatter`      | `xDecimals`, `yDecimals`                                | those of the column | Each axis is a different measure, each with its form.                                                      |
| `heatmap`      | `showValues`                                            | no                  | With 31 columns the figure does not fit in the cell; the color and the tooltip say the value.              |
| `heatmap`      | `showScale`                                             | yes                 | Without the scale, a color does not say how much it is.                                                    |
| `heatmap`      | `scaleFrom` (`min`, `zero`)                             | `min`               | From lowest to highest the differences are seen; from zero, only if zero matters.                          |

### 8. The name of a column (29-Nov-2026)

In the dataset, a column can have no label: `label` is `null` by default
(`datasetColumnSchema` in `packages/core/src/datasets.ts`, and `plainColumn` leaves it so). Its
`name` is the technical name the source gives (`ventas_netas`): it is not a language key and the
person did not choose it for whoever looks. Until the fifth round the widgets drew that name as
the header of the root of the two-level tree, in the tooltip of the donut, of the heat map and of the
tree, in the legend of the 100% bars when the series are measures and in that of the scatter
without groups (review of the contract, finding 4).

- **The label travels with the column, like the format and the decimals** (ADR 0038 and 0183):
  `ColumnSettings` carries `label` (`apps/web/src/server/query-run.ts`), `columnFormats` inherits it
  with the same rule as the format (the column itself, its sum, average, minimum or maximum and its
  running total; a count, a part or a ratio no) and `withFormats` puts it in the column of the
  result (`apps/web/src/server/page-data.ts`). `WidgetColumn.label` is optional. It is not a
  saved contract: the result of a shape travels in each request and carries no schema
  version, so there is no conversion.
- **Without a label, never the technical name.** `columnLabel(columna, en su lugar)` of
  `@mixto/widgets-kit/name` gives the label or what is passed to it:
  - in a tooltip, the neutral key `widgets.shared.value` ("Valor", "Value");
  - in the header of the root of the tree, nothing: without a label the root carries no header
    (`levels[0].upperLabel.show: false`). Measured with the layer in Node: with an empty name the
    library leaves all the same an empty strip above (the first group went down from 61 to 80 pixels), so
    not giving it a name is not enough;
  - in a legend, which has to tell series apart, the series by its place:
    `widgets.shared.seriesNumber` ("Serie 2", "Series 2").
- **Tests:** each `component.test.tsx` of the five widgets looks at the HTML and the option the
  widget passes to the chart with a column called `ventas_netas`: without a label it does not appear and the
  neutral key does, with a label the label appears. All five fail if `columnLabel` returns the name
  (I tested it). `page-data.test.ts` asks for the label in the column that comes out of the page part,
  also for a column with a label and without a format.

### 9. The list of the donut writes each value like its tooltip (29-Nov-2026)

The form of the donut chart was abbreviated by the total, which the chart does not write (it goes in the
hole, in HTML), and the list abbreviated each figure by its size: with a total of 1.2 million, a
part of 300,000 said "300.000 €" in the list and "300 mil €" in the tooltip (finding 8). Now there is
a single form for the value of a part, by the largest thing the chart writes (the largest
part, as in the tree), and the list writes with that same form (`writers.inShape`, in
`@mixto/widgets-kit/numbers`). The total of the hole is another figure and keeps its own. The test
compares the list with what the single function writes with the form of the series, in both cases
(no part reaches a million; one does).

### 10. Three minor items from the review of the contract (29-Nov-2026)

- **Heat map, without empty rows or columns.** A column or a row takes its place only with
  a cell whose crossing fits in both axes: a row that only crosses hidden columns (or the reverse)
  no longer takes an empty place and counts as hidden only if it did not fit in its axis (`Axis` in
  `model.ts`). A cell without a value does leave its row and its column, as before: that is stated underneath.
- **Heat map, without fixed pixels.** The place of the scale comes out of the theme (`ChartTheme.space` and
  `font.size`, through `useChartTheme`): it goes one unit from the bottom edge, as thick as the type,
  and the grid leaves it `3 × unidad + letra`. The other margins are put by the layer with its unit.
  Measured with the layer in Node: with the factory type size (12) and with the absurd one of the tests (21), the
  scale sits two units under the axis labels and does not step on them.
- **Scatter, a line by hand outside the points.** With `scale: true` the axis only reached
  the points and the line was not seen, although the count per quadrant spoke of it. Now the axis
  reaches the line and a bit more, to a round figure of the data scale
  (`axisReach` in `chart.ts`); inside the points, the axis stays as the library builds it. That way the
  count speaks of a line that is seen. I did not look at it in the browser.

The part about the scale and the axis of this point is replaced by point 11: measured in the browser, it was not
enough.

### 11. The scale and the axis, measured in the app (29-Nov-2026, seventh round)

The screenshots showed what the measure in Node did not see: on phone the bar of the scale covered
the label "Tienda", the scale showed no figure, and in the scatter the lowest and highest points
fell in the corner, over the figures of the axes.

- **The scale goes on top.** Below go the column labels and their real height is not known when
  building the option (the library estimates them, and with long labels or a narrow canvas the estimate
  was not enough). On top there is no label: the scale goes one unit from the edge, as thick as the
  type, without the library's factory padding (`padding: 0`), and the grid starts at
  `2 × unidad + letra`. It is the same strip as the legend of the bars.
- **The scale says its two ends.** The layer does it (`bindScale` in `value-format.ts`), not the
  widget: every continuous scale without handles carries its minimum and its maximum written with the form of
  the column, like each value of the drawing (ADR 0194). With handles no, because the handles already
  say the figures. The ends go one unit from the bar (`textGap`).
- **The scatter axis leaves air, with a rule.** `axisScale` in `chart.ts` builds the axis with
  the step the library would choose for those data (1, 2, 3, 5 or 10 times a power of ten, for
  five intervals) and closes it at the first tick that leaves at least half a step between the data and the
  edge. The line put by hand enters the range as one more data item, so the case of point 10
  falls under the same rule. It replaces `axisReach`.
- **Measured in the browser.** The walk notes what is painted on each canvas (`anotarDibujo` in
  `graficos-textos.ts`: the ink box of each text, that of each fill, and whether it is a gradient)
  and checks that the bar of the scale has one end on each side and nothing on top, that no text
  steps on another and that no point steps on a text. It adds a heat map with long labels and amounts,
  and a scatter with the line by hand outside the points, with their screenshots.
- **Open: column labels that do not fit.** With labels wider than their column (the case
  `calor-largo`, in half a desktop cell and on phone) the library paints none: its
  automatic interval hides them. In a heat map each column is a data item and its name has
  to be seen. The correct thing is for the layer to fit the label to the width of its band (breaking it into lines
  with `overflow: "break"` and the width of the band, which is only known after building the grid, and
  the whole name in the tooltip), with `interval: 0` on the column axis. It belongs to the layer and
  serves every category axis, so I did not cover it here with a cut by number of letters.
  Reproduced in Node with a canvas of 400 px. It stays in another pending item, in the layer; it enters main
  open.

### 12. The click on a point (29-Nov-2026, eighth round)

The five declare `select` in their version 1 with `SELECT_EVENT_DECLARATION` (ADR 0195) and pass
`onPick` to their chart only if `pointSelection` says there are interactions (ADR 0205). Version 1
changes without a 2 because none is published yet: their frozen copies were written
again. What is common is in `chartPicks` (`widgets-kit/src/control.ts`): a point emits its row and,
as value, the field its series draws; a whole category, only its row.

What is chosen in each one, and why:

- **Donut:** each part of a single row. **"Otros" is not chosen:** it joins several rows (or it is the
  "rest" of the engine, which is not a value of the dimension), so it has no cell to write.
  This also holds when "Otros" joins a single row past the cap: it is drawn as "Otros", and
  choosing that row would write a name that is not seen. The value is the field of the `value` slot.
- **Treemap:** only the leaves carry `row`. A group is not a row and its click would come out
  the same as that of its first leaf (ADR 0205, "What it does not do"), so it is not chosen; "Otros"
  neither. `nodeClick` was already off: the click chooses, it does not zoom.
- **100% bars:** a segment carries `row` only if **a single row** draws it with a value greater than
  zero (`Series.rows` in the model). A segment that adds repeated rows of category and series, one of
  the bar or of the series of "Otros", and an empty one have no row. The value is the field of its measure
  (without the series slot, the measure of that series; with it, the first). For the whole
  category (the click in the gap or on the bar outside a segment, with the axis tooltip): **without the
  series slot** all the segments of a bar are of the same row, the layer finds it
  (ADR 0205) and that row is chosen, without a value. **With the series slot the widget does not emit the category
  click** (`percentBarsPicks` in `component.tsx`). The layer delivers the row shared by
  the segments that declare one, and with series that is not enough: a segment without a row may add several
  rows or be "Otros", and the layer does not tell it apart from one at zero. Measured in the second review of the
  contract: Norte with Web (one row) and Tienda (two rows) delivered the row of Web; with a cap of two
  series, all the bars delivered that of Web although "Otros" was 50 of 60. With `from` over the
  series "Web" was written without anyone touching Web, which is what ADR 0205 gives as an example of
  what must not happen. Only the widget knows whether there is a series slot, so the fix is its own and
  the rule of the layer does not change. «con la ranura de series, tocar la categoría no entrega
  la fila de una serie que nadie tocó» (`component.test.tsx`) tests it, with the three measured cases; it gives red
  without the fix (checked).
- **Heat map:** each cell carries the row that draws it (the first that arrives at that crossing; the
  repeated ones are not drawn). The value is the field of the `value` slot.
- **Scatter:** each point is a row, also those of the "Otros" group (there the color is joined, not
  the rows). It emits **only the row, without a value**: a point is two measures and neither is "the
  chosen one"; sending the field of one would be inventing which.

None is left without choosing: in all five cross selection makes sense.

So that the bars could declare `row`, the layer now accepts `{ value, row }` in a stack in
parts (`checkStacks`) and, on changing the value for its part, keeps the object (`value-format.ts`):
before it rejected the object and left loose numbers. «una pila en partes acepta un dato con
su fila» (`declared.test.ts`) and the guard of ADR 0205 (`pick.test.ts`) look at it; both give red without the
fix (checked).

The walk «un clic en un punto cambia la variable de la página» (`composicion.ts`, on
desktop and phone) clicks on the donut, the heat map, the bars and the scatter of a
page with three variables and looks at the address (`v.canal`, `v.zona`, `v.tienda`). On phone the
clicks are mouse clicks on a canvas of 390 px, not touches.

As ADR 0205 asks ("What it does not do"), until task 22 selection from these five
charts is only with mouse or touch: there is no focus per point or table alternative. The chart says so
in its accessible name, not in text on screen: with interactions on `select`, the figure adds
"Se elige un punto o una categoría con un clic o un toque; con el teclado, todavía no". It is the
same key task 14 uses (`widgets.shared.pickByPointer`, ADR 0192), with the same text;
on joining main with task 14 (eleventh round) it was left only once in es.json and en.json, with the
text of main, which was the same. Each `component.test.tsx` tests it, in es and in en.

## What is missing (for the session that follows)

Done in the second round: the merge with main and `component.tsx` of the donut,
the heat map and the 100% bars, with `component.test.tsx` in es and in en, their texts and
"Otros" in `widgets.shared`.

Done in the third round: the declaration of the label in the layer (ADR 0204), `component.tsx` of the
treemap and of the scatter, the walks (`composicion.spec.ts` and `-telefono`), the
recipe in `verify-mixto` and the options table (point 7).

1. The screenshots in `docs/brand/widgets/composicion/` and `relacion/`.
2. `series.ts` of task 14 repeats the rule of `chart-shape` (point 6): it is unified when both
   are in main, not before.
3. Another change, with the second batch.

Done in the fourth round: the declaration of ADR 0204 stopped being only of the tree (`labelShows`,
with the whole of each module) and the 100% bars dropped the patch: their data is the value, the layer
draws the share (`shareStack`), the label says the share and the tooltip the value. The tree model
no longer computes a share that nobody drew, and the donut writes the share with the same rule as the
layer (`write.share`).

## What is assumed, and what happens if it fails

- **That the shape engine delivers one row per part.** If not (a page without grouping), the donut and the
  tree draw one part per row even if they repeat a name, the bars add and the heat map
  counts what is repeated. Nothing is lost or corrupted: it is seen.

## For the tasks that follow

- A new widget with a chart separates `model.ts` (reading) from `component.tsx` (drawing) and takes from
  `@mixto/widgets-kit/parts` the reading of slots and the cap.
- **Ideas, not defects:** the diverging palette for the heat map (the layer today offers the
  sequential one); the size of the scatter point by a third measure; painting "Otros" in a
  neutral color of the theme instead of the next of the palette.
