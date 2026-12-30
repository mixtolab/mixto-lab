# 0210. The declarative chart: a closed grammar that compiles to the layer

Phase and task: F2 · 16

Date: 2026-11-29. Status: accepted, reviewed (26-Dec-2026). The team confirmed on 26-Dec-2026 the
own grammar, without Vega-Lite. F2 task 16. It does not
change the chart layer (`packages/charts`), or the widget contract, or the page
document. It adds the package `packages/widget-declarative-chart` and its language keys.

## What has to be solved

The declarative chart is the door through which a person or an agent writes a chart the
catalog does not bring. What they write cannot execute code, load anything from outside, ask the library
for functions (formatters, `rich`, templates), or skip the theme, the single format function
or the size caps. An invalid or dangerous specification is rejected with an error that says which
field and why.

ADR 0137 left the grammar open ("it is taken when it is built"; Vega-Lite was the candidate).
It is taken here.

## Decision

### 1. The specification is the widget options, with a closed schema

It is not an option of the library or Vega-Lite. It is a strict Zod object, plain as
ADR 0157 asks, in the `options` of the `declarative-chart` widget:

| Option                                                   | What it is                                                                                       |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `layers`                                                 | One layer for each column of the `values` slot, in its order. From one to six.                   |
| layer                                                    | `{ kind: "line" }`, `{ kind: "area", stack }` or `{ kind: "bar", stack }`, each with its `name`. |
| `stack`                                                  | The name of a stack (the form of page names) or `null`. Only in area and bars.                   |
| `format`, `decimals`, `abbreviate`                       | The form of the value axis, with the lists of the single function (`FORM_FIELDS`).               |
| `references`, `valueBands`, `periodBands`, `annotations` | The marks of the series widgets (`MARK_OPTIONS`, ADR 0192), with stricter references (below).    |

Each list has its cap (six layers, six marks per class, names of up to 60 characters), and
no field carries an address, a color, a typeface, a function or a template: there is nowhere to
write them.

**The references are stricter than in the series widgets.** There a value line
written without a number is accepted and draws nothing, and a number next to a calculation is ignored. Here
both are rejected on saving: `kind` is always written, `value` is mandatory if it is `value` and does not
exist if it is `average`, `median`, `min` or `max`. The series widgets do not change: their schema already
has saved pages and tightening it asks for a new version with a conversion.

**The names are free text.** A name, a stack or a mark called like a key of
`Object.prototype` (`__proto__`, `constructor`) is saved and drawn like any other. The
cause was closed in the chart layer (ADR 0218), which also gives each series its color by its
place; this schema vetoes no texts.

**What is not an option, because of the base of ADR 0198.** The chart rules of the base
(`docs/brand/rediseno/sistema.html`) say "a single vertical axis per chart" and "with two series or
more there is always a legend". That is why there is no second axis or an option to turn off the legend: a
specification that asks for them is rejected like any key that does not exist. The thickness of the line,
the width of the bar, its corners and the air between bars belong to the layer and the theme, not to the
specification.

**Why not the library's option.** `checkChartOption` is a list of what is not accepted:
it takes care that a catalog widget does not skip the theme by carelessness, it does not withstand whoever writes to
break it. With the modules the layer registers today, an option written by an agent still
could, for example, put `link` on a piece of data of a treemap with `nodeClick: "link"`, and
the library opens that address in a window (also a `javascript:` one); or send lists without
a cap. Closing that in the layer would be another list of what is forbidden that grows with each version of the
library. Besides, the contract does not let such an option be saved: an options schema does not admit
`z.unknown()` (ADR 0157).

**Why not Vega-Lite.** It would be a second library and a second door to drawing, without the theme,
the single function or the tests of the layer. It compiles expressions with `Function`, which the content
policy of the app forbids; with `vega-interpreter` it complies, but in the test of ADR 0137
it drew 50,000 points in 283 ms against 67 ms of ECharts.

### 2. A single door to drawing

The specification compiles to a `SeriesPlan` and from there to a `ChartOption` with `seriesOption`, the
same piece of the series widgets (`@mixto/widgets-kit/series`). It is drawn with `WidgetChart`,
which goes through `drawableOption` and `checkChartOption`. The widget writes no key of the
library: what the layer does not accept does not arrive through here either, and what the layer promises (theme, single
form, declared marks) holds the same.

### 3. Two moments of rejection

- **On saving the page.** The schema rejects everything that is seen without data: a key that does not
  exist (`formatter`, `rich`, `color`, `link`, `series`, any key of the library), a wrong
  type, a value outside its list, a text or a list over its cap, a stack in a
  line. The error is that of the page document (ADR 0151): the path in JSON Pointer and a reason from
  a closed list, the same for a person and for an agent. The screen translates it through its
  language keys. Like every problem of a widget's options (ADR 0157 and 0159), the
  draft is saved with the problem in its check and cannot be published: publishing is refused with
  `page_not_publishable` and the same problem, so it never reaches the viewer. The walk
  `apps/web/e2e/declarativo.spec.ts` tests it.
- **On drawing.** What depends on several options or on the columns that arrived: that there be one
  layer for each column of the slot, that each annotation name a layer that exists and that a stack
  join layers of a single class. The cell says it with the error state of the catalog (D5,
  `DataState`), in es and en, with the field and the why, and draws nothing. If even so the layer
  rejected the compiled option (it would be a defect of this widget), the cell names the path it
  rejected.

**What is left pending, without a patch.** The rules of the second moment could be checked on
saving, because the columns of each slot are in the document (`data.slots`). The widget
contract (task 4) has nowhere to declare a check of several options, and adding it is changing an
approved contract: it is a decision of the team. Meanwhile, the error arrives on drawing.

### 4. What version 1 does not bring

A category or time axis and a value one, with lines, areas and bars. It does not bring horizontal
bars, projection, donut, scatter or the other modules of the layer: the catalog already has them, and
each one comes in later as a new version of the type, with its conversion, without touching what is saved.

## How it is checked

- `packages/widget-declarative-chart/src/spec.test.ts`: each dangerous form (function, template,
  `formatter`, `rich`, color, typeface, image, address, `link`, the whole library option,
  `__proto__` keys, lists and texts over their cap, non-finite numbers) is rejected with its path
  and its reason, against the schema the registry builds from the frozen copy.
- `compile.test.ts`: what the schema accepts compiles to an option that `checkChartOption` accepts, and
  the drawing rules give their error.
- `component.test.tsx`: the cell draws the chart or the error, in es and en.
- `hostile-names.test.ts`: each key of `Object.prototype` as a name, stack, mark, column and
  category goes through the schema, the reading and the compilation without changing anything global.
- `apps/web/e2e/declarativo.spec.ts`: in the app, a `__proto__` name is drawn and the tab stays
  the same. Without the patches of ADR 0218 this case fails.
- `widget.test.ts`: the suite of the widget contract.

**That they fail if it is loosened (measured on 29-Nov-2026).** With the bar layer as an object that lets
keys through, the contract suite fails and `spec.test.ts` does not load (the registry rejects the schema).
With the name without a cap two cases of `spec.test.ts` fail, one of them the background guard. Without the
check of the stacks its two cases of `compile.test.ts` fail.

## Changes from the review (26-Dec-2026)

- **`pnpm lint` failed** on the reviewed tip: the format of the table above and of the
  log was missing. It was applied; it changes no text.
- **The reason against Vega-Lite was incomplete:** it said the content policy forbids it,
  and ADR 0137 measured that with `vega-interpreter` it complies. It is corrected above.
- **Decided by the team (26-Dec-2026):** the own grammar stays and Vega-Lite does not come in, although
  the closed decisions of the project named it. If it is wanted some day, it comes in as another widget
  type or as a new version of this one, with its conversion.
- The code did not change. None of the tests broken on purpose passed (stack, fill, legend, odd
  layer, invalid stack, caps, annotation and mixed stack).
