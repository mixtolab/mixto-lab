# 0405. A donut says what moved it

Date: 2027-01-02. Status: accepted. The drawing was approved by the team before building it. It changes how
a donut is drawn and configured ([ADR 0193](0193-composition-and-relationship-widgets.md)), and keeps what
a whole is ([ADR 0403](0403-the-whole-of-some-parts-is-asked-of-the-source.md) and
[0404](0404-what-is-gone-is-in-the-whole-of-before.md)).

## Context

The donut was a circle of colors with a list of names beside it. It said how something is split, which whoever opens the page
every day already knows, and it did not compare. In a low card it was a small circle with its figure outside. Half of its words
and colors could not be changed.

## Decision

- **The shape says what moved the whole.** Each part takes the larger of what it is worth and what it was worth: what it had is
  soft, what came is strong, and what went away is an empty, dashed stretch. Without anything to compare with, the strong ones
  are those that make half of it, or nothing, as chosen.
- **One color by default.** The strength of the color already says something, and a name beside each part tells them apart better
  than six colors. One color for each part is a choice, and so is the color of each name.
- **Its table says the figures**, in columns that are chosen, named and ordered one by one. Before each name there is the same
  stretch it has in the drawing, small.
- **What stands out is said in the line of the title**: which one rose the most, which one fell the most, which ones make half,
  which ones are over the average. Each one is chosen, named and ordered, and pointing at it lights its part.
- **In a low card it is half of a circle**, which in the same height has twice the radius and room for its figure inside. In a narrow and tall one it takes the whole width, over its table.
- **Nothing empty is drawn.** A column with nothing to say is not there. When there is little room the columns that repeat another
  one leave first, then the names take two lines, and at the end the smallest parts are gathered in a line that can be opened.
- **A second dimension says what is inside**: what changed the most inside all the parts or inside the chosen one.
- **What does not add up is not split.** Its parts are as wide as each other, each one reaches as far as its figure, and a dashed
  line is the figure of all of them.
- **It is drawn on the page and not by the chart library**: its table is read, copied and heard as one.
- **Everything that is not the circle is apart** (`src/parts`): how the parts are read, said, painted, measured and configured. The
  treemap and the 100 % bars draw the same thing with another shape.
- **Version 2 of the type.** One made before keeps its colors, its columns and its words, and nothing is added to it.

## Options that were left out

- Two circles, one inside the other, for now and before. Two lengths on different radii cannot be compared.
- An arrow and a percentage beside each name over the same drawing. The shape would still say only how it is split.
- The names around the circle with lines. They cross when there are small parts, and there is no room in a card.

## Consequences

- The turn is the larger of both figures of each part, so when something fell the solid part does not close the circle. The empty
  stretch is how much is missing.
- Nobody knows the names of what is not there any more: it is one line.
- A donut over a model says what moved it only when the model can be compared.
