# 0329. A chart is configured on the page

Date: 2026-12-30. Status: proposed. The drawing was approved by the team before building it. It
changes two parts of ADR 0236: the preview draws what is not saved, and the bindings of the preview
may come from the browser.

## Context

A page was built from the gallery and, from there on, by editing its code. Everything a line chart
can do (which column, which calculation, names, strokes, goals, decimals) was in its options, and
nobody who does not write JSON could reach it. The color of each line could not be chosen at all. And
since the preview drew the saved version, trying something out meant saving a version of it.

## Decision

- **A widget is clicked on the page and its settings take the place of the gallery.** Closing them
  gives it back. On a phone they come up from below and the chart stays in view. For the keyboard,
  each widget has a button.
- **The panel is drawn from what the type declares**, and no screen names a type. A version of a type
  may carry `panel`: which options go in each section, which slot is configured field by field, which
  options go by the place of each field, and how to add and remove one. The control comes from the
  schema of the option: a switch, options side by side, a list, a number, a text or the colors of the
  theme. A test reads every type: each option has to be in the panel, or it does not pass.
- **A type without `panel` offers its title and takes the person to its code.** Only the line chart
  has one: the others follow one by one.
- **What is written is drawn without saving it.** `POST …/pages/{pageId}/draft` gives the page as it
  would look and `…/draft/data` its data, both over the document that arrives. They ask for
  `page.edit`, and each dataset and model asks for the same as writing a query: whoever could not
  read it does not see it here either. They save nothing.
- **Only what changed is asked for again.** Each widget carries a fingerprint of what it asks for: a
  new color runs no query. While the answer arrives, the widget keeps what it shows. There is one
  request for the drawing at a time and, behind it, only the last thing written.
- **What cannot be drawn leaves the page as it was**, and says so. An entry with a missing part (a
  band without its end) stays in the panel until it is complete.
- **Changing is changing the document**, as with the gallery. A value equal to the factory one is not
  written. A widget of an earlier version goes to that of today with its first change, with the
  conversion the server already does to draw it.
- **Undo and redo** cover the panel, the gallery, the code and opening an earlier version. What is
  typed in a row in one field is one step.
- **Line chart, version 5: a color for each line**, one of the six of the theme. Without choosing it, a
  line has that of its place, also behind a gray one, and the legend says the same as the drawing.

## Consequences

- Adding from the gallery still saves, as before.
- **It does not follow ADR 0257 yet.** The panel changes the document directly, and undoing puts back
  the earlier document instead of applying the inverse of each operation. Nothing is lost today,
  since saving names the version it works on. It has to change before a person and an agent work on
  the same draft: undoing would also take away what the other one changed.
- The panel groups dates by day, week or month only with a model, which declares its levels. The
  shape of a dataset groups by whole columns: that is for another decision.
- Moving and resizing a widget is still done in its code.
- Comparing needs a dataset with a period parameter; without one, the panel says so.
