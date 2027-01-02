# 0451. Touching a row filters the page, and it is set in the panel

Date: 2027-01-02. Status: accepted. With a filter of the same on the page, see
[ADR 0473](0473-touching-a-row-chooses-in-the-filter-of-the-page.md).

## Context

A list of names beside some charts asks for one thing: touch a name and see the rest of the page for it.
The engine could do it since ADR 0151, with a variable that whatever is touched writes and filters that read
it. It had to be written by hand in the code of the page, in three places that have to agree, and over a
model whoever wrote it also had to know what each widget can be filtered by.

## Decision

- **The panel has a block with what its type calls it** («On tapping a row»), with the widgets that can be
  filtered, each with its tick. Ticking one writes the variable, the interaction and the filter; unticking
  the last one leaves the page as it was.
- **What is touched is connected like a control of the page** ([ADR 0325](0325-a-filter-says-which-column-it-filters.md)):
  the same rules say what it can filter and by which column. So it holds the same for a loose table, for a
  model and between both, and it is known when the data is the same. If it is not, whoever builds says by which
  column.
- **It names no type.** What can be touched and says which point it was has the block: a table, and any
  chart that says it. It is filtered by what separates its points; with several, one is chosen.
- **It does not filter itself**: it would be left with the touched row alone. The row stays marked, and
  touching it again takes the filter away.
- **A month or an amount is not offered.** A month is many days, and no value of the others is equal to it.
- **The filter follows the widget.** If another column takes the place of the one it filtered by, those that have
  it are filtered by that one. If it goes away, or the widget does, nothing is filtered: a value nobody can
  choose would be a filter that is not seen.

## Options that were left out

- Writing the variable of a control of the page that filters by the same column. The widget itself is
  usually filtered by that control, and touching a row would leave it with one.
- Filtering everything there is without ticking, as other tools do. Some figures are there to be the whole
  the row is compared with, and it has to be seen which ones change.

## Consequences

- A widget added afterwards is not filtered until it is ticked.
- Two widgets that filter the same one each have their variable: what is seen is what both say.
