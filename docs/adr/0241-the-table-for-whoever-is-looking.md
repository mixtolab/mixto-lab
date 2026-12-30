# 0241. Searching, filtering and choosing in the table belongs to whoever looks

Phase and task: The team, 27-Dec

Date: 27-Dec-2026. Status: in force. The total with a filter and the shape of the filters change in 0243.

## Context

The team asked for more complete tables. The table of ADR 0191 only ordered and hid columns.

## Decision

- **Version 2 of the `table` widget**, with `search`, `columnFilters` and `selectable`, on by
  default. Version 1 stays frozen and is converted without changing anything.
- **Everything happens in the browser**, over the rows that already arrived: nothing is saved or asked
  of the server, and it does not change what someone can see.
- **How one filters comes out of the column type**: up to 30 distinct values, a list; text with
  more, what it contains; numbers, from and to (a percentage, in points); dates, from and to.
  The search box does not distinguish accents or capitals and reads the values as they are written.
- **The total and the subtotals come from the server** and are of all the rows. With a filter set,
  the subtotals hide and the total says "Total sin filtrar": a total that does not add up what is seen
  and does not warn of it deceives.
- **Choosing rows** holds while the rows are the same; if others arrive, it is released. It does not export
  or add up: exporting is another F2 task.
- **In a grid cell** the row area uses the height left over and in whole rows, with the
  `max-h-whole-rows` utility. It ends at the edge of the card when it has a total.
- **App lists.** `ListToolbar` puts the search box and the selectors together in a bar that filters
  while one types; what is chosen goes in the address.
- **Bars**: the maximum width goes from 24 to 40 px. It replaces that measure of ADR 0198.
- **Category axis names**: if whole they do not overlap the one beside, all are written.
  If they overlap and there are 44 px or more per category, the length is cut with "…". If not, the
  library decides, and also when the axis is of dates: a cut date says nothing.

## Consequences

The search box writes each row once and keeps it: with 100,000 rows the first letter takes longer
than the following ones. If a page does not want these tools, it turns them off in the widget.
