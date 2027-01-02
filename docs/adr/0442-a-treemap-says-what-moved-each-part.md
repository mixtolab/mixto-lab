# 0442. A treemap says what moved each part, and what is small is seen under one title

Date: 2027-01-02. Status: accepted. It changes how the treemap is drawn and configured
([ADR 0193](0193-composition-and-relationship-widgets.md)) over what the widgets of parts share
([ADR 0440](0440-what-draws-parts-is-in-one-place.md)), and keeps what a whole is
([ADR 0403](0403-the-whole-of-some-parts-is-asked-of-the-source.md)).

## Context

It was a surface of rectangles in six colors, each with a name that was cut when it did not fit. The colors said nothing, since the
name was already there, and nothing said what had changed. The smallest ones were a mosaic without names in a corner. It is
the shape for many parts, which is exactly when a donut and a bar stop being readable, so what it did worst was what it is for.

## Decision

- **Each rectangle says what moved it, always in the same place.** It takes the larger of what it is worth and what it was worth.
  What it had is soft, what came is a strong band at the bottom, and what went away is an empty, dashed one. All of the bands
  start from the bottom, so the ones of two neighbours are compared.
- **One color by default**, as in the donut and the bars. One for each part is a choice; what is inside a part has the color of its part.
- **Its name is whole, and its figures follow it while they fit**: in one line with a smaller letter before than in several lines, and
  nothing is written over the place where two colors meet. What each one says is chosen and ordered, one by one.
- **What cannot say its name goes under one title, where it is still seen.** «Others (9) 26.8» has its nine rectangles under
  it, each with its size and its band, and touching the title goes closer to them. Only as many are gathered as it takes for the rest to say
  their name; never a single one, nor one that is more than a tenth of everything.
- **With two fields, each part has a title over what is inside it**, with its own figure and change. Touching it goes closer, and the
  arrow before the title goes back. What the figure of a part has and nothing inside it says is one more rectangle.
- **The way the surface is split is the one in which the most of them say their name.** Several proportions are tried for each size of the cell.
- **What touching does is said by what is touched**: a rectangle filters the page, and a title goes closer.
- **With the keyboard it is entered once**, the arrows go from one rectangle to the next, and who goes closer stays where they were.
- **Version 2 of the type.** One made before keeps its colors at full strength, its figure and its cap of thirty, and nothing is added to it.

## Options that were left out

- Painting each rectangle from red to green by how much it changed. A large percentage of something small shines the
  most, it needs a scale beside it, and who does not tell those two colors apart sees nothing.
- Cutting the names with dots. Four rectangles that say «Dep…» are four rectangles without a name.
- Leaving the small ones out with a note. They are part of the whole, and it is where something new appears.
- A third field. Two titles one inside the other take the room that the figures need.

## Consequences

- It is drawn on the page and not by the chart library, so the package does not depend on it any more. The library still has its
  rectangles for whoever writes a chart by hand.
- A title takes twenty pixels from its part, so what is inside one is a little smaller than the same amount beside it. Inside one title
  the areas are right, and the figure is written.
- The cap of rectangles counts inside each part when there are two fields.
- What is below zero has no area: it is said under the drawing with how much it takes off the total.
