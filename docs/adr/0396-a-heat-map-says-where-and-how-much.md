# 0396. A heat map says where the highest and the lowest are, and what each row and column comes to

Date: 2027-01-01. Status: accepted. The drawing was approved by the team before building it. It changes how
a heat map is drawn (ADR 0193) and its panel (ADR 0354), and adds to panels what an option asks for (ADR 0329).

## Context

The heat map was a grid of one color. To know which cell was the highest one had to compare shades, and a
row or a column had no figure of its own. Its color always went from pale to strong, so a loss was drawn as
«a little» and a temperature below zero as «almost nothing». The first row of the data was drawn at the
bottom. On pointing at a cell, its card said the column and not the row.

## Decision

- **Whoever builds the page chooses what is said over the map**, one figure at a time: the highest, the
  lowest, the total or the average, how many are past a value and how many are not. Each one has its name,
  says or not where or of how much, and is moved, added and taken away in the panel. It starts with the
  highest and where, the lowest and where, and the total. Pointing at one of them lights its cell.
- **Nothing that is seen is decided by the code alone**: also the colors, the names of rows and columns, what
  the totals are called, their bars and what the card says on pointing are chosen. The code only says where
  each one starts. A test asks it of every word of a widget.
- **A list in a panel can have an order that is seen** (`panel.ordered`): its items are a row each, opened one
  at a time, and they are moved there. A list also says what it starts with, and an option can depend on what
  a list holds, so taking the total away stops asking the data for it.
- **Each row and each column says what it comes to**: bars if the figures add up, one more cell if they are
  averages. Adding up averages is never offered.
- **What the color means is chosen**: the higher the stronger, on both sides of a value, or only what goes
  past a value. By default the data decides: with something on both sides of zero, zero splits; an average
  is looked at against a limit; the rest, by height. The color of each side is chosen too, because more is
  not always better.
- **Each cell can be compared with its own row**, for when one row is so much larger that it leaves the
  others pale.
- **A cell without data is not a zero**: it is drawn empty and says so. A day that did not come keeps its
  place.
- **It is drawn on the page and not by the chart library**: its figures are a table that is read, copied and
  heard as such, in the order the data comes.
- **An average is asked for, not worked out.** The average of a row is not the average of its cells when
  each one comes from a different number of rows. The type declares it (`panel.asks`): which additional shape
  an option needs, and with which calculations it is not needed because the widget can add up itself. The
  editor writes that shape with the same filters and the same calculation, gathered by fewer dimensions.
- **That is done where every change of the editor passes**, and not in the panel: the field of a chart can be
  changed from somewhere else, and its averages would be left being those of the previous one. What somebody
  wrote by hand in that shape is not touched.
- **The widget does not trust it either**: an average of another measure, of another calculation or by
  another dimension is not shown.
- **Version 2 of the type.** One made before keeps what it said: the same cells with the same color, and
  nothing added. What is new is turned on in its panel.

## Options that were left out

- Only changing the colors of the library's chart. It cannot give the rows and columns a figure of their own
  in line with the cells, nor be read as a table.
- One switch for everything that is said over the map. It was built so at first: whoever wanted the lowest
  without the total could not have it.
- Keeping both drawings. Two of the same type that look different have to be explained and kept.

## Consequences

- **With a model there are no averages nor totals of rows and columns.** The answer of a model does not say
  how each measure is gathered, and its question does not take additional shapes. The map leaves them out
  instead of guessing. The same happens with rows that are not grouped.
- When a result arrives cut, nothing is added up: what is missing is not known.
- In dark mode, with the two inks of the theme, a figure over a middle tone reaches a contrast
  of 3.7 with the color where it is lowest.
- On a narrow card the figures do not fit in the cells: they are in the card that opens on pointing.
