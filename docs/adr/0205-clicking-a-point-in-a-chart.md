# 0205. The click on a point of a chart

Phase and task: F2 · 17

Date: 2026-11-29. Status: accepted. It touches the chart layer (`packages/charts`, ADR 0142 and 0194)
and its React piece (`packages/widgets-kit/src/chart.tsx`).

## What was missing

The cross selection from a chart (ADR 0195, "For the tasks that follow", point 6) needs
the widget to emit `select` with `row`: the index of a row of `data.main.rows` (ADR 0195, point
1). The layer delivered no click, and the widget cannot listen for it alone: it does not see the library (ADR
0142). It goes before the series widgets of task 14, so that they declare their event in version
1 and do not need a version 2 only to add it, as happened to the indicators.

## Decision

### 1. The data says its row

A point can be chosen if the option declares its row: `row`, in the data (`{ value: 6, row: 3 }`,
also `{ value: [instante, cifra], row }`, a node, a flow or a child of a tree). The layer does not
know about rows or results: it returns the one the widget wrote. A point without `row` is not chosen.

`checkChartOption` rejects a `row` outside a data item of a series (`series[i].data`, `nodes`,
`links`, `edges` and their `children`) or one that is not an integer from zero. Inside `dataset.source`
nothing is looked at: there the keys are the names of the columns the data brings, and a column can
be called "row". Those points are not chosen (the layer only reads `series[i].data`, and today it does not even register the
dataset component of the library).

The row has to reach the library: no stage of the layer that rewrites `data` may
lose it. The guard test «la opción que se dibuja conserva la fila de cada dato, en cada
muestra y variante» (`pick.test.ts`) looks at it, walking `FIXTURES` and `VARIANTS`.

**Why in the data and not by its place.** The place of a point in the series is not the row: the
series widgets leave out, on a time axis, the rows without an instant; a projection is another
series with the same points; and in a tree or a sankey the library numbers the nodes its own way. The
row written in the data holds the same for all types.

### 2. What it delivers

```ts
interface ChartPick {
  readonly row: number; // the row declared in the data
  readonly series: number | null; // its place in option.series; null = a whole category
}
```

`ChartSettings.onPick` receives it in the layer, and `onPick` of `WidgetChart` and `ChartCanvas` in the React
piece. Nothing of the library comes out: neither its event parameters nor its instance.

- **A click on a point** delivers its row and the place of its series in the option the widget built.
  The widget knows which column each series draws, and with that it builds the `value` of the event (the name of the
  field, like the indicators, ADR 0195, point 7). A click on a point without a row delivers nothing,
  not even its category.
- **A click on a chart with an axis tooltip** (`tooltip.trigger: "axis"`) that does not land on a point
  chooses what the tooltip is showing: the category under the cursor, which the library already located on
  moving it. On the phone the touch moves the cursor before the click, so it holds the same. Without this, on
  a line one could only touch a symbol of a few pixels, and the library hides them when there are
  many points.
- **The row of a category** is the one shared by the points of the tooltip that have a row; it goes with
  `series: null`. The points without a row (an "Otros" segment) do not count. **If they bring different rows
  nothing is chosen**: with one row per category and series (the 100% bars with the series
  slot) the category is not a row, and delivering that of one series would write with `from` the
  cell of a series nobody chose. That rule belongs to the layer, not to each widget. Nor does a segment that adds up several rows
  have a row: the widget does not declare it.
- **The tooltip opens on moving the cursor and on clicking** (`TOOLTIP_TRIGGER`, `"mousemove|click"`):
  the layer fixes it and rejects `triggerOn` in the option. That way the category is that of the place of the click
  even if the cursor has not moved after a data change. With `"mousemove"` alone, that
  click chose the previous category.
- **Without `onPick`** the layer listens for no clicks: neither in `createChart` nor in `ChartCanvas`. While
  it has one, `ChartCanvas` delivers the click to the last thing it received (`canvasSettings`); if the
  widget gains or loses its `onPick` (its interactions change), the chart is built again.
- **After a data change** the row is that of the new data: the axis tooltip is read from the
  option that is being drawn.
- The marks (`markLine`, `markArea`, `markPoint`) and the base of a waterfall (`spacer`) do not respond
  to the cursor (ADR 0194), so they are not chosen either.

### 3. How a widget uses it

```tsx
const selection = pointSelection(props.interactions); // ADR 0195, point 7
<WidgetChart
  option={option} // each data item with its `row`
  onPick={
    selection
      ? (pick) =>
          pick.series === null
            ? selection.pick(pick.row) // a category: only the row, without `value`
            : selection.pick(pick.row, fieldOf(pick.series))
      : undefined
  }
  …
/>;
```

**Which `value` goes with `series: null`: none.** A category was chosen, not a measure, so the
event carries only `row`; `pointSelection.pick` accepts the value as optional and then does not send it
(not even empty). The viewer already treats a `value` that does not come as nothing to write from the value (ADR
0195, point 2): `set_variable` with `from` keeps reading the cell of the row.

The type declares `select` in its events with `SELECT_EVENT_DECLARATION`, like the indicators. Without
interactions for `select`, the widget does not pass `onPick`.

## What is assumed, and what happens if it fails

- **The library returns the data as it arrived** in the click on a point (`params.data`, of its
  public interface). An axis tooltip names each point by its place in the series, and the data is read
  from the option being drawn, that of the widget. If any of that changes, `pick.test.ts` gives red and
  on screen the click chooses nothing; a wrong row is not written.
- **An internal piece of the library (echarts 6.1.0):** the way it tells which points an
  axis tooltip shows (`dataByCoordSys[].dataByAxis[].seriesDataIndices`, in the `showTip` event). The
  test «elige la categoría bajo el cursor» looks at it; if it changes, it gives red there. On screen only the
  click by category would be lost, not the click on a point.
- **The legend drawn in Node.** With the SVG surface of the tests (`ssr: true`) the library puts
  on the legend the data of its series, and a click there comes out as a click on a point. In the
  browser it does not happen. That is why the `componentType` guard is tested on `pointPick`, not touching
  the drawing.
- **A click on a point does not also choose its category.** The surface tells of the click before
  the library says whether it landed on a point, so the category waits for the click to end (a
  microtask, without deadlines) and a point replaces it. «sobre un punto entrega el punto, una
  sola vez» looks at it, which with the category delivered at once gives red.

## Caps

There are no new queues or caches. The layer remembers only the points of the open tooltip (at most one per
series), and releases them on closing. The category of a click waits only until the click ends.

## How it is checked

- `packages/charts/src/pick.test.ts`: the drawing is touched as a person touches it (the cursor arrives,
  presses and releases). Bars, two series, pie (each slice with its row), treemap,
  line with an axis tooltip (with categories, on a time axis and zoomed), a data change, a
  click outside the grid, the shared row and the different rows, the chart released before
  the click ends, a point without a row, without a listener, where `row` can go, `triggerOn`, and the guard
  that the row reaches the library. The cases that look that nothing is chosen also touch a
  point that is chosen. Each piece of the click was broken on purpose one by one, and each break gives
  red (the review of 29-Nov named nine that stayed green).
- `packages/widgets-kit/src/chart.test.tsx`: the click reaches the last thing the chart received, and
  without `onPick` the layer does not listen. `control.test.ts`: `pick` without a value sends only the row.
- The pass through React (`WidgetChart` passes `onPick` to `ChartCanvas`) has no test here: there is no
  DOM environment. The walk of task 14 covers it, which has to click on a point and on
  a category, on desktop and on phone, and look that the event arrived.

## What it does not do

- **It is not chosen with the keyboard: it is left for task 22**, which asks for everything operable with the keyboard
  and a table alternative for each chart (the internal record). The layer has no focus per
  point: it draws on a canvas, and its summary for a screen reader is a text. The two ways out use
  this same contract: a walk over the points inside the layer would call the same `onPick`, and
  a table outside the canvas would call `selection.pick(row, value)`. Until then selection
  from a chart is only with mouse or touch, and the widget says so.
- **The chosen point is not marked.** An indicator says with `aria-pressed` and with the underline whether it is
  chosen; a chart not yet. It does not touch `ChartPick`, but to mark the chosen category the
  widget has to know which column feeds each variable, and `WidgetEventUse.selects` only brings
  names (`packages/widgets/src/view.ts`); `isChosen` only knows about field variables. It is going to ask for
  a change of ADR 0195 in `view.ts`, which is a sensitive path.
- **A group and a leaf of a tree are not told apart** (the same a node and a flow of a sankey):
  if both carry `row`, the click on the header of the group comes out the same as that of a leaf. Today
  it is enough not to declare a row for the group, which then is not chosen. If one wants to choose a group,
  `ChartPick` adds a field; it is adding, not changing.
- **Clicks that are lost or do two things** (measured in the review of 29-Nov):
  - A click on a name of the library legend that lands on the grid turns off the series and
    also delivers a category. The widgets use `ChartLegend` (HTML), so today it does not happen.
  - A point without a row on a chart with an axis tooltip delivers nothing, and two pixels to the side the
    category is delivered. With `triggerLineEvent: true` the whole fill of an area stays deaf.
  - A touch of 300 ms or more chooses nothing: the surface only builds the click from a short touch. It serves
    to press and read the tooltip without choosing.
  - A double click is two clicks: the viewer chooses and removes (ADR 0195, point 2), as in an indicator.
  - If the chart is released before the click ends, the category is not delivered.
- **The hand cursor** is put by the library over each point, whether it can be chosen or not. It was not touched: it goes
  with the redesign.

## For the tasks that follow

- The series widgets (task 14) write `row` in each data item and in that of its projection, declare
  `select` in version 1 and pass `onPick` only if there are interactions.
- A treemap that is chosen from turns off `nodeClick`: if not, the click also zooms into the node.
- **The 100% bars**: a stack in parts accepts `{ value, row }` (`checkStacks`) and, on
  changing the value for its part, keeps the object and its row (done in another change). The guard test
  here gives red if a sample or variant of the layer with `row` loses it.
