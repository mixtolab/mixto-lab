# 0441. The 100 % bars are compared by one part, and a single one says everything

Date: 2027-01-02. Status: accepted. It changes how the 100 % bars are drawn and configured
([ADR 0193](0193-composition-and-relationship-widgets.md)) over what the widgets of parts share
([ADR 0440](0440-what-draws-parts-is-in-one-place.md)), and keeps what a whole is
([ADR 0403](0403-the-whole-of-some-parts-is-asked-of-the-source.md)).

## Context

They were bars of six colors side by side with a list of names under them. Only the first and the last part of a bar start where
those of the next one do, so the ones in between could not be compared, and nothing said what had changed. Two fields were always
needed to have something to see: with one, each bar was a single part, all of it 100 %.

## Decision

- **Split once, it is a single bar of all of it.** Each part says inside its stretch its name, its figure, its share and its change,
  and those that do not fit are in a list under it. In two rows of the grid there is room for all of it. What moved it is in the
  bar, as in the donut: what came is strong and what went away is empty and dashed.
- **Split twice, or in several measures, there is a bar for each part, and they are compared by the one that starts at the edge.** Its
  share is written in its stretch, in the same place in every bar. Touching the name of another part puts it first.
- **A line crosses them where all of them together are.** What goes over it is strong and what is missing is empty, so the
  bars that are out of the ordinary are seen before reading. It may be told against the time before instead, or not at all.
- **The other parts are behind**, pale, in two tones that only keep them apart. One color for each part is a choice, and so is its
  full strength: then there is nothing left to tell apart what is over the line, and its control is not offered.
- **Dates stand up, in their order, and everything else lies down from the largest share.** It can be chosen.
- **A bar says its figures in its own line**, in columns that are chosen, named and ordered one by one. When there is no room the ones
  that are said again elsewhere go out first, then the smallest parts and bars are gathered. A name is never cut so much that it
  reads the same as another one: the bar gives it the room.
- **What does not add up has no bar of 100 %.** A single one says its figures with the one of all of them, as the donut does. Several
  are not drawn, and it is said, unless the source says what each bar is.
- **The panel says which slots an option needs** (`filled`, and `orFilled` inside a condition). What a control does may depend on
  whether there is one bar or several, and the panel only knew how to ask for another option.
- **Version 2 of the type.** One made before keeps its colors, its words and its shares in every stretch. With a single
  field it becomes one bar, because one made of a single part said nothing.

## Options that were left out

- The name of each part inside every bar. It says the same in each line and only fits in the largest one.
- Lines that join the same part from one bar to the next. With more than three bars they cross all of the drawing.
- A mark in the slot of the parts for a new widget to start with it filled. The first field is what it is split by, and that is
  already something to see; the second one is asked for when it is needed.

## Consequences

- It is drawn on the page and not by the chart library, so the package does not depend on it any more.
- The decimals of a change also reach the one that is in points, in the three widgets that say parts.
- `filled` is offered to every type. None of the others uses it yet.
