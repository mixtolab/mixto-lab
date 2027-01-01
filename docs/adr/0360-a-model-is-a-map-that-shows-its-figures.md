# 0360. A model is a map, and everything in it shows its figures

Date: 2026-12-31. Status: accepted. Fourth stage of putting the data first.

## Context

A model was built in five tabs: tables, joins, cuts, metrics and calendar. No tab showed the others,
so nobody saw what a measure read or which page used it. And none showed data: whether a join matched,
or how much a measure came to, was only known after publishing the model and drawing a widget with it.

## Decision

- **The model is one screen, a map**: its tables with the columns it uses, what joins them, its
  measures and the pages that ask for them, from left to right. Choosing something lights the way it
  goes through, on both sides.
- **What is chosen is tried under the map with the data of the draft.** A measure, by what separates
  it; a join, by how many rows match and which do not; a table, by its rows; a column, by what it
  brings. The same goes for what is being written and has not been added yet.
- **The figures come from a preview of the draft** (`models/[modelId]/preview`), which answers with
  the document it is sent and saves nothing. It passes the same checks as saving, and asks for the
  permission to edit the model.
- **Nothing charges on its own**, as in a table (ADR 0359): what the screen asks for by itself is
  answered only with what does not cost. If reading costs, it says so and the person decides.
- **A model with something wrong still answers.** What is wrong is left out and the rest is read, so
  one lost column does not turn off the whole map. What is wrong is said on the piece that has it.
- **Names are not part of what is asked.** The preview gets the model without titles, so writing a name
  does not read the source again.
- **A model starts from what can be measured.** With its first table, the screen offers how many rows
  there are and what each number adds up to, with their figures, and one touch adds one. Bringing a
  table also makes its text columns separate, which was the tab of cuts.
- **Joins are proposed, never made alone.** A match by name appears dotted on the map. Joining by
  columns with different names is done by choosing them, and seeing what matches before accepting.
- **The order on the map is by name.** Saving does not keep the order of the document, and the map
  does not move because of it.
- **One vocabulary**: table, column, measure, join, model. «Metric» and «cut» are gone from this screen.
- **It is the same workbench** as the page and the table: the list at the left, one line that says what
  is chosen and what can be done with it, a panel at the right to change it, and undo.

## Consequences

- The address keeps what is chosen. The ones of when there were tabs (`?tab=`) still lead to the same.
- A preview over a source that does not bill leaves readings in the history of its tables.
- On a phone what is chosen goes first and the map under it, one piece per row and without lines.
- The pieces of the map are not moved by hand: their place comes from what joins them.
- The word «dataset» is still in the list and in the menu. It changes when both become one place.
