# 0182. The state panel takes up the widget cell

Phase and task: Fix

Date: 2026-11-27. Status: in main, not reviewed. Fix, on the viewer (ADR 0166) and the
state catalog (ADR 0161). What is marked as a proposal was not asked for by the issue.

## Context

The viewer grid gives each widget a cell with a minimum height: `h` rows of the space
scale (`min-height` in `grid-css.ts`). ADR 0166 said that this way "the loading silhouette already has the
final size". It was not true: the state panel (`DataState`) asked for its own height, and that height does not
come out of the grid. On the test page of two rows, the cell with data measures 220 px and the loading one, 303
(`visor-celda.spec.ts`, with main's viewer). While the widget was loading, was without data or had an
error, the cell grew up to the panel; when the data arrived it went back to its height and everything below went up. ADR 0161 already
noted that the loading silhouette did not have the final size.

It was not a matter of the indicators: it happens with any widget whose box is lower than its panel.
The indicators (ADR 0173) only showed it because they measure 2 rows.

## Decision

**1. The state panel asks for no height: it takes up what is left over in the cell.** `DataState` receives `fill`.
With it, the panel goes in a hole (`flex-1`, `basis-0`, `min-h-0`, without content in the flow) and is
drawn inside, in absolute position. The hole is as large as what is left of the cell after the title, and
the cell measures what the grid gives it in any state. If the panel does not fit, it scrolls
inside (the error one, which has a button and a text that must be readable); the loading silhouette is
clipped, because it says nothing. The centering is `justify-center-safe`: while it fits it goes to the center and,
if it does not fit, it starts at the top, so nothing is left out of reach above. With `fill` the panel is
compacted (proposal): the icon goes next to the title and not above, the text goes down to `text-caption`, and the
margins and gaps shrink. With that, in a cell of 2 rows of a column of 4 on desktop the
title, the text of a source failure and the "Intentar de nuevo" button fit (screenshot in
the internal record); with a longer text, the button is left below, one
scroll away.

**2. The viewer uses it in every state of the cell.** `WidgetCell` passes `fill` in loading (also that
of a suspended component), without data, data error, widget not available, code failure and
broken widget. `AppDataState` only forwards the option. No widget decides it: it belongs to the cell, so
it holds for all, also those that do not exist yet.

**3. The notices next to the data do not change.** "Incomplete" and "outdated" are a line over the
data and not a panel: they carry no `fill` (the component ignores it for them) and add their line to the
content of the cell, as always.

**4. A container that cannot be drawn asks for its height again (proposal).** Its children go
below its error and the cell grows with them. With the panel in a hole that shrinks, the error
could be left without room. That state never moves to "with data" in the same cell: there is no jump to
avoid.

**5. The walk measures the cell, not only looks.** `visor-celda.spec.ts` and
`visor-celda-telefono.spec.ts` take a page of widgets of 2 rows through the four states
(loading, without data, error and with data, with a "try again" in between) with a test data
source that answers when the walk says, without deadlines. At each step, each cell measures
what the grid gives it (its computed `min-height`) and what is below starts where it starts with
data. On desktop (1280 px) and on phone (390 px).

## What is assumed

- **The title and the padding of the cell fit in its height.** With one row (80 px) and a title of two
  lines the cell already measured more than its box, with or without a state. The panel does not make it worse: the hole is as large as
  0 and the state is clipped. It is a widget with a box too low for its title; the
  editor says it, not the viewer.
- **A widget with data that measures more than its cell** (a long table) keeps growing, as before.
  This fix prevents the state from being the cause of the jump; it does not clip or scroll the data. If
  a table must scroll inside its cell, it is another decision (see below).
- **`justify-center-safe` and `inset-0` are supported by the viewer's browser.** Tailwind 4.3 generates
  `justify-content: safe center`. In a browser that does not understand `safe`, the rule is discarded and the
  panel stays at the top instead of the center: it looks worse, nothing is lost.

## What was not chosen

- **Fixing the height of the cell (`height` instead of `min-height`).** It would make the state and the
  data measure the same, but it would clip a table or a long text, and ADR 0166 chose that the
  content can stretch the cell.
- **Measuring each panel and giving it a minimum of its own.** It is the per-widget patch that today does not exist; the
  cause is that the panel rules over the cell.
- **Raising the `min-height` up to the tallest panel.** It would cover the symptom in the indicators and
  would break the low boxes that do fit.

## For the tasks that follow

- **Widgets 13 to 18:** they inherit the mold. A new state in the cell goes through `AppDataState` with
  `fill`; if a widget needs to paint its own loading silhouette, let it draw it inside the height of
  its cell and not of its own.
- **The panel that scrolls and the keyboard.** A state panel that does not fit scrolls inside;
  whoever uses a keyboard reaches the retry button (focus brings it into view), but not a text without
  controls. The accessibility review (task 22) decides whether that panel carries `tabIndex={0}`.
- **Silhouette with the final shape.** The common silhouette is still one (two bars). A silhouette per
  widget type, with the shape of what comes, is left for whoever needs it: it already fits in the cell.
- **Scrolling the data inside the cell.** If a long table must scroll inside instead
  of stretching the cell, it is decided with the table widget (task 13): today it stretches.
