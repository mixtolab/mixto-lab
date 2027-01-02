# 0423. Touching a figure of a row draws it in the page

Date: 2027-01-02. Status: accepted.

## Context

A page with eight figures and a chart only draws one of them, and whoever reads it wants to see how each
one is going. The engine could already do it: a variable of type `field`, a row that writes it when it is
touched (`select`) and a chart with that variable where its figure goes. But it had to be written by hand
in the code of the page, the chart called each figure by the name of its column, and the page took the
row for a filter, so the filters of the page stopped being offered for it. The name, the icon and the
format of each figure of a row were also only in the code.

## Decision

- **The panel of a row has «On touching a figure»**: the widgets that draw the figure that is touched,
  each with its tick. Ticking one writes the variable, the interaction and what the chart has to
  calculate; unticking the last one leaves the page as it was.
- It is read from the document, like the filters (ADR 0325), and **it names no type**: a row is what shows
  several figures without grouping and says which one is touched; whoever draws it groups the same table
  and shows only one. One that draws more, or that uses the same name for another calculation, is seen
  with the reason it cannot be ticked.
- **The choices follow the row.** A figure that is added, removed or renamed is so in the variable and in
  what the charts calculate, wherever in the editor it is changed from. What somebody wrote by hand in the
  code is left alone.
- The chart calls the figure what the choice is called, and not its column. Its own name and format, which
  were of the figure it drew, are taken out when it is connected; its colors stay.
- **A row that says which figure is touched is still a figure**: the filters of the page filter it.
- Each figure of a row is set in the panel: its name, icon, format, decimals and which change is good.

## Options that were left out

- A new type of «metric selector» that goes over the chart: it already exists (`control-segmented`), and it
  takes a line of the page to say the names of the figures again.
- Joining the row and the chart in a single widget: neither could be used alone or go in another place.

## Consequences

- It works over a table. Over a model, since
  [ADR 0438](0438-a-variable-says-which-measure-of-a-model-is-shown.md).
- A choice has a name but no format: a rate calculated in the page is a percentage in the row and a plain
  number in the chart, until a choice can say it.
