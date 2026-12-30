# 0195. The events of a widget, the controls and navigation with context

Phase and task: F2 · 17

Date: 2026-11-27. Status: accepted, reviewed (F2 task 17, another change, first batch). It touches two sensitive
paths: `packages/widgets/src/` (`view.ts`, what the component receives) and
`apps/web/src/server/page-viewer.ts` (what the server delivers to the viewer).

## What was missing

The page document already declares interactions (`set_variable`, `clear_variables`, `open_page`,
ADR 0151) and each type declares its events (ADR 0157), but a component had no way to emit an
event or to read the variable it shows (ADR 0178, "For the tasks that follow"). Without that there are no
controls, cross selection or navigation.

## Decision

### 1. The widget emits a name; the document says what happens

`WidgetViewProps` adds `interactions` (`packages/widgets/src/view.ts`):

- `emit(evento, detalle)`. The detail brings what the event has: `value` (what a
  control chose), `row` (the chosen point: the index of a row of `data.main.rows`) and `only` (of the
  variables the event clears, which ones).
- `events`: per event, which variables it writes, which it writes from the point, which it clears and whether
  it opens a page. An event without interactions is not there, and emitting it does nothing.
- `variables`: **only those its interactions name**, with label, type, value, whether they are at the
  page value and, in a field one, their candidates. That way a control reads what it shows from the
  variable of its `set_variable`, and a widget does not see the rest of the page state.

The component does not receive the address, the router or the document. The viewer resolves the event with
the document's interactions (`apps/web/src/lib/viewer/interactions.ts`, `resolveEvent`), in their
order: the one that comes later rules over the same variable. The viewer still names no type.

**Why the contract was not enough, and how it ends up.** What task 9 fixed (ADR 0166, point 3) for
`WidgetViewProps` was the id, the type, the options, the data, the language, the format and the areas: all
for reading. The approved summary of the contract (ADR 0157) declared the events of a type, but left
"what the component receives" out, so a type could declare `change` and had no way to emit it, nor
to know which value to show. `interactions` is the minimum that is missing: an `emit` and what the document
says of its own events. It is **optional** (`interactions?: WidgetInteractions | undefined`): a
widget that emits no events (those of tasks 12, 13, 14 and 15) does not read it and its tests do not pass it, and
for them nothing changes. The viewer always passes it; without interactions in the document it arrives with
empty `events` and `variables`. A control that does not receive it, or that does not find the variable of its
event, says so in its cell (`widgets.controls.unbound`) instead of drawing something that would do nothing.

### 2. Which value each action writes

- **`set_variable` without `from`** writes `detail.value` if at a glance it is of the type of the variable
  (`fitsVariable`). The complete check is done by the server on reading the address (ADR 0178): the
  browser does not load Zod.
- **`set_variable` with `from`** (cross selection) writes the cell of the point (`valueFromCell`):
  text, number, logical, fixed date, a candidate of a field variable, or an element of a
  list. **Choosing again what is already chosen removes it**: in a list that element goes out and in the others
  the variable is left with nothing chosen (a field one does not change: it cannot be left without a value). A range,
  a comparison and a granularity do not come out of a cell: nothing is written.
- **`clear_variables` returns each variable to the page value**, and stops remembering it (proposal:
  ADR 0151 only said so for a field one). It is the same as "Volver a los valores de la página",
  variable by variable: the author who wants "nothing chosen" sets that value as the default. With `only`
  the widget narrows to some of those the event names, never to another.
- **`open_page`** passes a fixed value, a variable **as it is left after the event** or a cell of the
  point. If an event opens a page, it only navigates there: its variable changes are not applied first
  on this page (two navigations in a row would depend on their order).

### 3. The cascade is not a new piece

A control with options of a dataset is a widget with data: its options are the rows of its main
shape. Depending on another control is naming the parent's variable in its data binding (a
parameter or a filter): selective recomputation (ADR 0178, point 5) already asks for its options again
when the parent changes. What was missing is that the child not keep a value that is no longer in its
list: the parent declares `clear_variables` on the child in its same event.

### 4. The address of the other page

`open_page` names an id; the viewer lives at `/w/<espacio>/p/<nombre>`. The server delivers, instead
of the id, the name in the address of each destination (`targetSlugs`, one query per page view):
only pages of this workspace and already published. A destination that is not there arrives as `null`, the click does not
navigate and the page says so (`viewer.variables.notOpened`). The destination decides on its own whether whoever
arrives can see it.

The values travel as text (`passSearch`): here it is not known of which type each variable of the
destination is, and there they are checked as in any address. What is not named comes out of the preference or
of the page value. If they do not fit in the cap of 6,000 characters there is no navigation: no half
address is sent.

### 5. A change does not push another variable out of the address (minor K6b of another change)

`change` discarded without a warning a variable that was already in the address when another grew. It was
decided **not to let it grow** (`changeSearch`): if with the new values one of them does not fit, or a variable that
is there today stops fitting, the whole change is not applied and the page says which one was meant to
change. A variable that already did not fit before does not stop another's change. The test provokes the case
(`interactions.test.ts`, «no deja crecer»).

### 6. The controls of the first batch

Six types, each one in its `packages/widget-control-<tipo>` with the mold of ADR 0173, all of the
`controls` category and all with a single event:

| Type                     | It writes                                      | Options from                               | Event                 |
| ------------------------ | ---------------------------------------------- | ------------------------------------------ | --------------------- |
| `control-date-range`     | `date_range`                                   | its shortcuts and, if wanted, two dates    | `change` with `value` |
| `control-select`         | `choice`, `text`, `number`, `list`, `field`    | its data, or the field candidates          | `change` with `value` |
| `control-comparison`     | `comparison`                                   | not comparing, previous period or year     | `change` with `value` |
| `control-granularity`    | `granularity`                                  | hour, day, week, month (and quarter, year) | `change` with `value` |
| `control-segmented`      | `choice`, `text`, `number`, `field`, `boolean` | its data, the candidates, or yes and no    | `change` with `value` |
| `control-active-filters` | (none: it clears)                              | the variables of its `clear_variables`     | `clear` with `only`   |

- **What is common goes in `@mixto/widgets-kit`, not copied in each control:** `control.ts` (which variable
  a control shows, when two values are the same, the options that come out of the data, the value
  on choosing and the search without capitals or accents), `control-text.ts` (the date shortcuts and how
  a value of any type is read) and `choice-group.tsx` (the group of options with the browser's
  controls: option buttons or checkboxes, in a row like the chips of Tinta or in a list).
- **The date shortcuts are not computed in the browser.** Each shortcut writes a relative range
  (`{ kind: "relative", preset: "this_month", … }`), which the server resolves in the zone of the workspace
  (ADR 0187), the same as the default value of a parameter. "Otras fechas" writes two days without
  a time (`fixed`), which have no zone.
- **Choosing what is already chosen** in a multiple selector removes it, and an empty list is left with nothing chosen
  (`null`: the filter does not apply), not as an empty list.
- **A value the control does not offer** (a relative range of other days, a comparison
  shift, which arrives from the document or from the address) is shown too, chosen: the person sees
  what is being looked at even if they cannot choose it from there.
- **Caps.** A control reads at most 500 options of its data (`CONTROL_OPTIONS_MAX`); the segmented one
  draws at most 12 (`SEGMENTS_MAX`). Those over are not offered and the control says so
  (`widgets.controls.truncated`); the data cut by the shape too.
- **The label** is that of the variable (its `label`, or its name). It goes above in muted text, like
  the filters of Tinta, or only for the screen reader (`showLabel: false`) when the title of the
  cell already says it.
- **On phone** each option measures what a touch does (`max-md:min-h-touch`), like the chips of Tinta.

### 7. Version 2 of the indicators (third round)

`kpi-card` and `kpi-row` move to version 2, which only adds the `select` event (the touch on an
indicator): it brings the point (row 0, the only one they have) and, as `value`, the name of the field of the
indicator, to write a field variable (`value: ["field"]`, the metric selector of another
widget). With `from: { kind: "point", field }` it writes the figure of any column of that row, and
with `open_page` it takes it to another page.

- **The conversion from 1 to 2 leaves the widget as it is** (`upgrades[1]`): nothing of version 1
  stops holding. The frozen copy of 1 does not change; that of 2 was written by `writeMissingFrozen`.
  The contract suite of each one runs the two versions and an example of 2 with the event.
- **What is common goes in `@mixto/widgets-kit/control`:** the declaration of the event
  (`SELECT_EVENT_DECLARATION`), `pointSelection` (it emits and says which one is chosen) and the class of the
  button (`PICK_TARGET`). It is not copied in each indicator.
- **There is a button only if the document gives interactions to `select`.** Without them (or in a document
  of version 1) the indicator is drawn as before: nothing that would do nothing is offered.
- **The button is the name of the indicator** (in the card, the figure plus the field for the screen
  reader, because its name is the title of the cell) and its touch area covers the whole
  indicator. `aria-pressed` says whether a field variable of its event has that name as its value, and the chosen
  one is underlined with the primary color of the theme: it is not marked with color alone.
- **The name that is written is that of the result column** (the `name` of the measure). It is the
  same as the candidates of a field variable choose, which are output fields of the shape
  (ADR 0151): a card with `slots.value: [{ kind: "variable", name: "metrica" }]` shows what
  was touched in the row. A name that is not a candidate is not written (`fitsVariable`).
- **The walk from summary to detail** (`apps/web/e2e/controles.ts`, on desktop and phone)
  uses it whole through the real data route: the segmented one chooses the region, the row changes the
  metric of the card, the card opens the detail with both (`open_page`), there the active
  filters remove the region, and the back button returns to the filtered detail and to the summary as it was left.

### 8. The bar of 300 ms, with the data route (fourth round)

Measured over the walk from summary to detail, with the real data route (task 8, ADR 0183),
the test source in local Postgres and the `standalone` build of the walks
(`MIXTO_BUILD_TEST_WIDGETS=1 pnpm build`), on the 8-core M1 Pro: from the click on a region of the
segmented control to the card with the new figure, which is `change`, the page built again on
the server and the data request of the widgets that use the region. **12 changes, between 90 and
222 ms, median 118 ms.** The back button, 82 to 89 ms. It includes Playwright's wait between
one attempt and another of `toContainText`, so it is an upper bound. The test reads the clock and did not
stay in the repo: it is a temporary `.spec.ts` that uses `prepararResumen` of `e2e/controles.ts`, touches
`Sur` and `Norte` in turns and takes `performance.now()` before the click and after
`expect(tarjeta).toContainText(cifra)`; it was run with `~/.mixto/e2e-con-turno.sh <ese archivo>`.
It does not count an average device or a remote source.

`targetSlugs` has its test with Postgres (`page-viewer.test.ts`, «cada página que abre un widget
llega con su dirección»): an unpublished destination arrives as `null`, and also one of another workspace,
even if the published version names it (written by hand in the database, because publishing does not allow it). Without
the workspace condition, or without the published one, it gives red.

## What is assumed, and what happens if it fails

- **The point is a row of the main shape the widget had in sight.** If the data
  changed between the drawing and the click, the index is read against the result the viewer passed to
  that drawing; a row or a column that is not there writes nothing.
- **Two tabs or a double click:** each event is a navigation to a complete address; the last
  one wins, as in ADR 0178. Nothing saved is lost or corrupted.

## Caps

There is no new queue or cache. The query for destinations asks for at most as many pages as the page view has
interactions, and the statement deadline of the connection cuts it.

## For the tasks that follow

**What is missing of task 17** (this round left the path of the events, without any control):

1. ~~The six controls of the first batch~~ (second round, point 6), with the component test
   of each one (third round). Version 2 of the indicators with `select` stayed in the third
   round (point 7).
2. ~~Cross selection and navigation from the indicators~~ (third round, point 7).
3. ~~The walk from summary to detail with the back button, on desktop and phone, and the
   screenshots in `docs/brand/widgets/controles/`~~ (third round, point 7). ~~The
   `verify-mixto` skill~~ (fourth round): it cannot press the back button, the walk covers it.
4. ~~The test of `targetSlugs` with Postgres (`page-viewer.test.ts`): an unpublished destination or one of another
   workspace arrives as `null`.~~ (fourth round, point 8).
5. ~~Measuring again the bar of 300 ms with the data route of task 8~~ (fourth round, point 8).
6. Cross selection from charts, when the base PR of task 14 comes in.
7. ~~The F2 log~~ (fourth round).

**Possible improvement.** The screen reader reads the choosable card as "21 (mirar tickets)", with the
name of the column: a result column brings no label. That of the candidate of a field
variable that names it (`choices`) could be taken, when there is one.

## Changes from the review (28-Nov-2026)

Reviewed by: Fable 5.2, high effort. The summary of the contract (`interactions` in `WidgetViewProps`, the
four new types and what `page-viewer.ts` adds) is approved as it is in "Decision",
points 1 and 4.

**A second event is built over the first.** Each change is a navigation, and while the server
builds the page the one seen still has the previous values. A second control touched in that while
(the segmented one and right after the indicator row, for example) built its address with
`page.variables`, that is, with the old value of the first: the first change was lost without a warning, and
if its variable was remembered, the saved preference ended up different from what was seen. "The last
one wins" (the assumption above) holds for two clicks on the same control, not for two controls. It only
worked if the server answered before the second touch.

Now `apps/web/src/lib/viewer/pending-values.ts` keeps the values of the last navigation until
its page arrives (the one seen has the address that was asked for) or the person goes back or forward
(`popstate`). A page of an earlier navigation that arrives first does not release it. `go` and `apply`
of `useVariableUrl`, and `resolveEvent` in the viewer, work over `latest()`: the variables with what is
pending on top. There are no deadlines: it does not depend on how long the server takes.

- The test that provokes it: `controles.spec.ts`, «dos controles tocados seguidos, antes de que
  responda el servidor, quedan los dos». It holds back the navigation responses of the summary until
  after the second touch. With the previous code it gives red; with the fix, green.
- The logic, without a browser: `pending-values.test.ts`.

**Assumption, and what happens if it fails.** What is pending is released on seeing the address asked for. If the server
redirects to another page, the viewer is unmounted and what is pending goes with it. If a navigation fails,
Next reloads the whole page. In no case is anything saved different from what the person chose.
