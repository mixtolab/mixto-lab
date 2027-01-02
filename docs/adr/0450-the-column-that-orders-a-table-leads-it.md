# 0450. The column that orders a table leads it

Date: 2027-01-02. Status: accepted.

## Context

A table took a strip for its buttons, a line between columns, an icon in every heading and a row of 44 px,
and the figure and its change were two columns. Beside a chart, ten rows of three columns fit. With
everything drawn the same way nothing said where to look, and on a phone each row became a card, so two
rows could not be compared.

## Decision

- **A new look, `compact`, with which a table is born.** Rows of 28 px, each figure with its change beside
  it, the name and the headings always in sight, and the total over the rows. The looks there were stay.
- **The column the rows are in order by is the only one with a body**: behind its figures goes their
  outline, from row to row with no gaps, and the line of its goal if it has one. It moves with the order.
  Where the column has no room for it beside the figure, it is only a soft fill: no line crosses a number.
- **Touching a row does one thing**, chosen in the panel: it opens what there is to know of that row,
  filters the page or does nothing. Without choosing, it filters if the page is connected to it and opens
  if not. Opened, what it was before, the middle one and its place fall under their own column.
- **A column says its figure, its change or both**, and the rows are put in order by either.
- **A heading takes two lines only if it does not fit**, and figures are shortened only if whole they do not
  fit. A name that is cut is read whole in the card that follows the mouse and on reaching it with the
  keyboard.
- **The tools go at the end of the line of the title**, as icons. Searching opens its box there.
- **On a phone it is the same table**, with rows of 36 px and the name fixed, and only the table moves
  sideways.
- All of it is version 9 of the table. One that was saved before keeps its look and its figures as they
  were until somebody changes it in the panel.

## Options that were left out

- The chosen row with its detail on the right: to see ten figures of ten rows they would have to be touched
  one by one.
- A bar in each row: a few pixels each, repeated in every column, that compete with the figure.
- Moving what was already published to the new look: whoever made it did not ask for it.

## Consequences

- What is drawn depends on what fits, so it is measured in the browser. Without it, or before it, the table
  is read the same, with its figures whole.
- Only the rows in sight are drawn. The keys go from row to row by their number and not by what is drawn.
- Putting in order by the change covers the rows that arrived. Over a model with more rows than those, the
  question has to ask for that order; the widget has no way to ask it again.
