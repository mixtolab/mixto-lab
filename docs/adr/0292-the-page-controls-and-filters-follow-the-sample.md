# 0292. The page controls and filters follow the sample

Phase and task: The team, 28-Dec

Date: 28-Dec-2026. Status: accepted. Changes the control heights of
[ADR 0214](0214-the-scales-of-the-new-base.md) and the shape of the page controls of
[ADR 0195](0195-controls-events-and-navigation-with-context.md). Follows ADR 0222, 0240, 0241 and 0243.

## What was happening

The team asked, more than once, for the look of Mixto Lab to follow the approved sample. The app departed from it in
three things that show on every screen (the whole list, with captures, goes in another change):

- **The filters of a published page** were cards with a title: the date one showed six shortcuts,
  two fields and a button, and the stores one, the whole list. The three together took about 330 px before
  the first figure. In the sample approved on 26-Dec they are one row of controls under the title.
- **Everything was bigger.** A control was 36 high with 14 type; in the sample, 32, and 28 for that of
  a bar.
- **The selector and the date were the browser's own**, with its arrow and its calendar, different on each
  system. In the sample they are our own.

## Decision

### 1. Two control heights, those of the sample

They are those of the sample approved on 26-Dec: 32 and 28.

- `controlHeight` goes from 36 to **32** (compact: from 32 to 28). It is that of a form, an action or
  a filter chip.
- `controlSmallHeight`, new: **28** (compact: 24). It is that of a bar: small buttons
  (`h-control-small`, `buttonClass(variant, "small")`).
- The type of a button becomes `support` (13) and that of the small one `caption` (12). The text of a field
  stays in `body` (14).
- The tab uses its own height, `tabHeight`, which goes from 40 to **36**, that of the sample.
- On a phone both controls and the tab measure what a finger touches (44), as before.

Component measures are not part of the saved theme (ADR 0214 and 0276): they change for every
workspace, also for those that have their own theme. The colors of each theme do not change.

### 2. Our own selector and date, with the browser's control underneath

`SelectInput` and `DateInput`, in `@mixto/ui`, are used like a `<select>` and an
`<input type="date">`: with `<option>`, `value` or `defaultValue`, `name`, `required`, `min`, `max` and
`onChange`. The browser's control stays on the page, hidden and taking no room, and it is the one that
holds the value: the form sends it with its name, the browser checks `required`, `min` and `max`,
and `onChange` arrives the same. What is seen is a button that opens a list or the month sheet (`Calendar`).

- On choosing, the value is written into the hidden control with the prototype's setter and announced
  with `input` and `change`, as the person would do it: that way React sees it.
- The selector is a select-only combobox: it is walked with arrows, Home, End and the
  first letter; Enter or Space choose; Escape closes and gives the focus back.
- The month sheet is walked by days, weeks (arrows), months (Page Up and Page Down) and years (with
  Shift). Each day is a button with the whole date. The week starts on the day the
  workspace says, the month and the days are written with its format, and "today" is that of its zone (ADR 0187 and 0229).
  `calendarWriter` writes it, in the single format function of `@mixto/core`, and "today" is read by the
  zone reader (`zoneClock`): no piece of the interface builds its own `Intl`.
- `Select`, the field with a label, already uses `SelectInput`. The other screens that write a
  `<select>` or a browser date move to these pieces in another pending item. Parts 2 and 3
  (figures, chart and table of the page; home, settings, gallery, dataset and model) are left for other
  pending items.

### 3. The controls of a page go without a card and in a row

- A widget of the `controls` category is drawn **without a card**: with no border or padding, on the
  sheet and as high as what it has. Its cell does not take the minimum height of its row (100 px with the factory
  unit), so a row of filters measures what a field does. Its title still names the region
  for the screen reader; on sight the chip says it. While loading it takes the height of its chip, so
  that the page does not jump when the data arrives (ADR 0182). If it cannot be drawn (no data, no
  permission, with a data or widget error), the state asks for its own height and goes in a card with the
  name of the control in view, so that one can read which filter it is and its button can be touched: without a
  minimum height, a state that fills the cell ended up cut off. It comes from the category of the
  type, not from its name.
- The boxes a chip opens (`Popover`) measure at most the height left on the screen and
  scroll inside: on a phone, "Aplicar" can always be reached.
- In the single-choice list, each option is a button: the arrows walk without choosing, and Enter,
  Space or a click choose and close. With the browser's radio buttons, each arrow chose, closed
  the box and asked for data.
- **The selector and the date range are a chip** that says what it filters and what is chosen
  ("Tienda Todas", "Período Este mes") and opens a box: the list, with search if they are many, or the
  shortcuts and the month sheet. In the range, the first day chosen is the start and the second the end
  (if it comes before, they are swapped), and "Aplicar" uses them.
- **Segmented, granularity and comparison** are a one-piece view selector: a muted
  track with the chosen one in white, and the name of the group on the left, on the same line.

It does not change the document of the page or that of any widget: it changes how what they already say is drawn.

### 3b. How each piece looks, according to the sample

- **Border of a secondary button and of a chip**: `--mx-border-strong`, the theme's edge moved
  8% toward the ink (`mixedColors` in `theme-scales.ts`). With the factory theme it gives that of the
  sample, and that of an own theme comes from its colors: no saved theme changes.
- **View selector**: the track carries the veil of what is grouped (`accent`) and the chosen option the
  color of a card, with an edge and a shadow; in light it is lighter than the track and in dark, deeper.
- **The period chip** names what is a whole week, month or year ("Semana 51" with its
  dates in grey, "diciembre de 2026", "2026"). The week belongs to the year in which most of its
  days fall, with the week that starts on the day the workspace says; with Monday it is that of ISO 8601.
- **The single-choice list** is a menu of rows, with no circles: the chosen one in grey and with its
  check mark.
- **"Nothing chosen" can be written**: the selector (version 2 of its widget) adds the option
  `allLabel`, because "Todas" does not agree with just any list. Empty, it uses the app's text. The
  conversion from version 1 leaves the widget as it was.

### 4. The contrast of a field's border does not go down

The border of a field stays at 3 to 1 against the background (ADR 0222). The sample has it softer. It is left as a
**proposal** for the team: a filter's chip and a selector's button are recognized by their text and their
arrow, which is what the contrast rule for controls asks, so they could carry the soft border
of a card; the fields where one types, could not.

## Consequences

- The reference captures of the walks change and have to be taken again.
- Whoever builds a page with the controls spread over wide columns sees them far apart: the chip
  goes at the start of its cell. Bringing them closer is setting narrower cells.
- A walk that chose with `selectOption` on a `Select` now opens the button and chooses the option.
