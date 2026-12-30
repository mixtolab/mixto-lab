# 0192. Series widgets: line and area, bars and a dual-axis combo

Phase and task: F2 · 14

Date: 2026-11-27. Status: proposed, not reviewed. F2 task 14, first batch of Series.
It goes over the base PR of another change (ADR 0194), already in main. It touches no sensitive paths and adds no migrations. It changes
`pnpm-lock.yaml` (three new packages, and the common piece declares `zod`).

## What was done

Three widget types, each in its package, which are discovered on install (ADR 0166):

| Type          | Package                       | Slots                                                                |
| ------------- | ----------------------------- | -------------------------------------------------------------------- |
| `line-chart`  | `packages/widget-line-chart`  | `axis` (1), `values` (1 to 6), `projection` (0 to 6)                 |
| `bar-chart`   | `packages/widget-bar-chart`   | `axis` (1), `values` (1 to 6)                                        |
| `combo-chart` | `packages/widget-combo-chart` | `axis` (1), `bars` (1 to 6), `lines` (1 to 6), `projection` (0 to 6) |

The axis admits `date`, `datetime`, `text` and `integer`. The projection, the reference lines, the
bands and the annotations are **capabilities** of each type, not separate types (the internal record,
"Catalog of F2 widgets").

## Decision

### 1. What is common goes to the piece (`@mixto/widgets-kit/series` and `series-schema`)

The three widgets read the result the same and build the same kind of option: what changes is which series go and
of what type. That lives in the common piece, not copied into three packages (ADR 0184):

- `series.ts` (read by the browser, without Zod): `seriesOption(result, plan)` builds the chart
  option from a `SeriesPlan` (which slot is the axis, which series go, on which value axis, whether
  they are stacked or filled, whether they go sideways and which marks they carry). Also `partsOf`, `readNames`,
  `readMarks` and the caps.
- `series-schema.ts` (only the definition, with Zod): `MARK_OPTIONS`, `NAMES`, `FORM_FIELDS`,
  `AXIS_SLOT`, `measuresSlot`, `SERIES_SIZE` and the labels of the options.

Each widget is left with its plan (`linePlan`, `barPlan`, `comboPlan`) and its component.

### 2. How the axis goes

- **`date`**: category axis with the `date` form of ADR 0164. The layer writes each date as it
  comes, without passing it through a zone.
- **`datetime`**: time axis. Each point goes in milliseconds (`Date.parse` of the ISO text): the
  layer does not admit a text that can be read two ways (`time-axis.ts`), and the axis ticks
  are put by the layer in the zone of the workspace (ADR 0169 and 0187).
- **`text` and `integer`**: categories, as they come. A year (`2026`) is not written "2.026".
- **A row without a value on the axis** goes as "no data" (`-`, which the layer writes with the reason
  `missing`). It is not lost.
- **The order** is that of the rows: the shape decides it (`sort`), not the widget.

### 3. The numbers

- The value axis takes the form of the first column of its slot, with what the person fixes
  (`format`, `decimals`). It is abbreviated like the figure of an indicator (`writers.value`): with `auto`,
  from a million; and abbreviated, without the decimals of the column unless the person fixes them.
- The tooltip of each series goes with the form of its column, whole, without abbreviating.
- In the combo each axis has its form (`leftFormat`…, `rightFormat`…).

### 4. The projection

A column of `projection` continues that of `values` (or `lines`) that takes its same place. It is the
recipe of ADR 0194: two series with the same name, the real one and the projected one with `projected: true`,
which starts at the last real point so that the stroke is not cut. A value without a partner goes without
a projection. Since the dotted line cannot be read without seeing the stroke, the widget says it with text above the
chart ("Punteada: proyección.").

### 5. The marks

Four lists in the options, of up to six each (`MAX_MARKS`):

| Option        | What it is                                                                                           | How it is drawn                                    |
| ------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `references`  | Reference line: a written value or the average, the median, the minimum or the maximum of the series | `markLine` on the first series of the left axis    |
| `valueBands`  | Band over the values (`from`, `to`)                                                                  | `markArea` with `yAxis` (or `xAxis` when sideways) |
| `periodBands` | Band over the axis (`from`, `to`, as they come in the result)                                        | `markArea` with the axis value of its row          |
| `annotations` | A text over the point of a series (`at`, `series` by place)                                          | `markPoint` with `coord`                           |

**In a stack** (the stacked area, the stacked bars), the annotation goes where the segment of
its series ends, not at the height of its value: the sum the library builds (`samesign`, each value over the
previous series of its stack whose total has its sign). The same decides whether the axis is abbreviated: what
the stack reaches, not a series alone. And the projections of a stack are stacked among themselves, in a
separate stack (`<pila>:projection`): over the real one, the last point was counted twice.

A band or an annotation that names a value of the axis the result does not bring **is not drawn**:
where it would go is not invented. The marks never go over the projection. The style and the label are put by
the layer (ADR 0194, point 4).

### 6. Options and their default value

| Option                           | Default        | Why                                                                                  |
| -------------------------------- | -------------- | ------------------------------------------------------------------------------------ |
| `area` (line)                    | `none`         | The line alone is that of Tinta; the area is asked for (`filled`, `stacked`).        |
| `stacked` (bars, combo)          | `false`        | Grouped, they compare among themselves; stacked, only the total.                     |
| `horizontal` (bars)              | `false`        | Sideways is for a ranking with long names: it is asked for.                          |
| `names`, `barNames`, `lineNames` | `[]`           | Empty is the name of the column, as in the indicator row.                            |
| `showLegend`                     | `true`         | With a single series the legend is not put all the same: the title already names it. |
| `format`, `decimals`             | `auto`, `null` | Those of the column (ADR 0038).                                                      |
| `abbreviate`                     | `auto`         | From a million, like the indicators.                                                 |
| The four lists of marks          | `[]`           | No mark is by default.                                                               |

### 7. The period comparison: what these widgets need (for another change)

Today it does not arrive: `WidgetData` has nowhere to carry it (ADR 0183, point 9), and changing it belongs to the widget
contract and to `page-data.ts`, which come in another change after task 17 (decision of the
orchestrator, 27-Nov-2026). The three types declare `compare: false` in their version 1. What they will
need:

- **What they receive.** Next to `main`, for each row of `main` and each column of `values`, `bars` or
  `lines`: the comparison value and the variation (`ComparedRow` of `@mixto/query`: `comparedWith`
  and `values[]` with `comparison` and `variation`). Also the rows that are only in the comparison
  period (`comparisonOnly`), with the current date they are paired with.
- **How they draw it.** Each series adds a comparison series, with the name
  "<serie> (comparación)" from the language keys and a new declaration of the layer
  (`series[i].compared: true`) that paints it as Tinta says: `chartAxisLabel`, 1.5 px, solid.
  In bars, a muted bar beside it. The tooltip of each point adds the variation with
  `writers.change`. A point of `comparisonOnly` goes in the category of its current date, with the current
  series empty there.
- **How it comes in.** Version 2 of each type with `compare: true` and its conversion
  (`upgrades[1]`, without changing the options). `seriesOption` adds the comparison series; the plans
  of each widget do not change.

### 8. The click on a point or on a category (ADR 0205), in version 1

The three types declare `select` in their version 1 with `SELECT_EVENT_DECLARATION` (ADR 0195, point
7): the click entered the layer before these types did main, so they do not need a version 2 only
to add it. The frozen copies of version 1 carry it.

- **Each data item carries its row** (`{ value, row }`; on a time axis `{ value: [instante, cifra],
  row }`), also those of the projection and those that have no value. The row is its place in
  `data.main.rows`: on a time axis a row without an instant is not drawn, and the place of the point is
  no longer the row. Each category has a single row (one per value of the axis), so the whole
  category is also chosen.
- **The `value` of the event.** On a point, the field of its series (`seriesFields`, in the order of
  the option): the name of the column it draws, like the indicators. A projection says that of
  the series it continues: the person sees a single series with its dotted segment, and what they choose is that
  measure. On a category (`series: null`), none: only the row (ADR 0205, point 3).
- **Only with interactions.** `seriesPick` returns `undefined` if the document does not give
  interactions to `select`, and then the layer does not listen. A series that is not in the list chooses
  nothing: a field that is not known is not written.
- **The name of the chart says it.** With interactions, the figure adds "Se elige un punto o una
  categoría con un clic o un toque; con el teclado, todavía no" (`widgets.shared.pickByPointer`).
  The keyboard and the table belong to task 22; the mark of the chosen one is left pending (ADR 0205,
  "What it does not do").

## What is assumed, and what happens if it fails

- **A point of the chart is a number of the library.** `toNumber` turns the value into a double: a value
  above 2^53 is drawn and written in the tooltip rounded to that double. The exact figure is
  that of the table (the table alternative belongs to task 22). Nothing is lost or saved.
- **The library shares out the palette by series name.** The HTML legend (`ChartLegend`) paints by
  the place of each name. If two series are called the same, the library gives them one color and the legend
  two. ADR 0194 says it; here a name is only repeated if the person writes it the same.

## Caps

There are no new queues, lists or caches in memory. The lists of the option have a cap in the
schema and in the reading (six series, six marks per list, 40 letters per mark name and 60
per series name); on going over it, the schema rejects and the reading leaves the first ones. There are no
new waits.

## How it is checked

- `packages/widgets-kit/src/series.test.ts`: the axis (date, instant, category, no data), the
  projection, two axes, sideways, the abbreviation and the marks; each built option passes
  `checkChartOption` of the layer. And the reading of the marks against the schema.
- Per widget: `widget.test.ts` (the contract suite), `options.test.ts` (the reading against the
  schema) and `component.test.tsx` (in es and in en, with the real texts).
- The rules of a widget's code are looked at by `packages/widgets-kit/src/rules.test.ts`.
- `apps/web/e2e/series.spec.ts` and `series-telefono.spec.ts`: the page with the three widgets, with
  data that arrives through the real data route, in es and in en, in light and in dark; they take the
  screenshots of `docs/brand/widgets/series/`.
- `apps/web/e2e/series-clic.spec.ts` (mouse) and `series-clic-telefono.spec.ts` (touches): on
  bars, the line and the combo, a point writes the variable of its cell and the measure of its
  series, and a category only that of its cell; choosing the region again removes it. It is the test of
  the pass through React (`WidgetChart` passes `onPick` to `ChartCanvas`) that ADR 0205 left for here.
  The bars and the categories are located by reading the pixels of the canvas.
- `series.test.ts`, «el clic en un widget de series»: the row on a time axis with a row without an
  instant, the field of each series (the projection, that of its own) and what each click emits.

## For the tasks that follow

- **The second batch (waterfall and calendar heat map)** goes in the PR that closes another change. The waterfall
  uses `spacer` (ADR 0194). The calendar asks to register the calendar coordinate system in
  the layer, with its theme and the names of month and day from the format function with the zone and the
  first day of the week of the workspace (enabled by the orchestrator, 27-Nov-2026).
- **Breakdown by a dimension** (one series per region, instead of one per column): the plan does not
  ask for it. It is a `split` slot and building the series from the rows in `seriesOption`.
- **A label at the end of each line instead of a legend** (Tinta, "Series chart"): it asks that the
  layer draw `endLabel` with its style; today the legend goes on top.
- **Choosing a band or an annotation with a control** (and not by writing the axis value) belongs to the
  editor (task 21).
