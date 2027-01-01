# 0399. A table is set column by column, on the page

Date: 2027-01-01. Status: accepted. It closes what was left of the table in the panels of [ADR
0329](0329-a-chart-is-configured-on-the-page.md), goes with the data beside the page ([ADR
0388](0388-the-data-is-always-beside-the-page.md)) and adds to what an option asks for ([ADR
0396](0396-a-heat-map-says-where-and-how-much.md)).

## Context

The table was the widget with the most settings and the one with the fewest of them on screen. What each
column is called, how it is drawn, its format, its color, what it is compared with and its rules could only be
written in the code: the panel said «this is still changed in the code: settings of each column». Some things could
not be changed at all: the word «Total» and its place, the order the rows start in, how wide a column is and how
tall a row.

## Decision

- **Each column of the table opens in the panel, in its order, with everything that is its own**: its name, how
  it is drawn, its format, its color, what it is compared with, whether it shows its total, its rules, its states
  and its icons. It is moved there. It is added and taken away beside the data, as in any other chart, and
  what is its own goes with it.
- **Nothing of a table is left to be written in the code alone.** What the table decided by itself is an option:
  the name and the place of the total, the first order, the width of each column, the room of the rows, a
  background every other row, how many rows a group has, and a figure without the bar the first one gets.
- **A control is there only while it does something.** To say when, a type can now look at what is beside an
  option, at what contains it, at whether a list has any item, at whether the widget is compared with another period
  (`orCompared`) and at whether the column holds figures or names (`orOf`). A way of drawing or a yes that
  needs more data says which (`needs`), and it is offered if the data is there or can be asked for.
- **A column that names another one is chosen by its name** and never by its place. When columns change places, or
  one leaves, whoever named it follows it.
- **The totals are asked for by the panel** with the same calculation as each column. Totals written before with
  fewer figures than the table has are completed; the ones written with another filter or another calculation are
  left as they are.
- **Version 8 of the type.** One made before looks the same: if it showed no totals, they are turned off in the
  panel, and if it showed those of some columns, the others say that they do not show theirs.

## Options that were left out

- A table of the panel to set the columns of a table, one line each. With eighteen settings per column it does
  not fit beside the page, nor on a phone.
- Adding and taking away columns also in the panel. It was built so before the data was beside the page; two
  places for the same thing have to be explained and kept.
- Offering every control always, and saying that one does nothing. Whoever moves it and sees no change thinks
  that it is broken.

## Consequences

- **The groups that open and the data of the sparklines are not chosen in the panel yet.** They are more data, not
  settings: they belong beside the data, and today they come with the table or from the code. What is
  about them is offered only when they are there.
- With a model there are no totals, for the same reason as in the heat map: its answer does not say how each
  measure is gathered.
- The tones of a rule are three: good, attention and bad. Another color is not offered because it would not say
  what it means.
- A state looks at its own value. Only the rest of the ways of drawing can take their tone from another column.
- The color of the bar that the first figure gets by itself is chosen after choosing that bar: the panel knows what was
  chosen and not which figure is the first one.
- Every control is tried on the whole table, in each way of drawing and with each kind of data, by
  `packages/widget-table/src/panel.test.tsx`. How a phone draws it is walked apart.
