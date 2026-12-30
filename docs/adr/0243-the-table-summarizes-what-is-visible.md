# 0243. The table summarizes what is seen and the page chooses how each cell is read

Phase and task: The team, 27-Dec

Date: 27-Dec-2026. Status: in force.

## Context

The team asked for more complete tables: rows in blocks with their subtotal, states and progress inside the
cell and light filters. With ADR 0241, on filtering the subtotals disappeared and the total was still
that of everything.

## Decision

- **With a filter the total of what is filtered also goes** and the subtotals of each block. The browser computes
  them, but only where it gives the same as the server's total: sums, counts, minimums and
  maximums. For that each column of a result says where it comes from (`WidgetColumn.agg`). On an
  average, a distinct count or a masked column it says "—"; if the rows arrived cut,
  none is computed. The total of everything stays beside it, as "Total sin filtrar".
- **Version 3 of the `table` widget**, with two cell shapes chosen by whoever builds the page:
  `status` (color and icon per value, in `marks`) and `progress` (bar and percentage against the comparison
  measure or against `full`). Nothing is decided by the column name or by its values.
  Against a measure in another currency or unit there is no progress (ADR 0223). Versions 1 and 2 stay
  frozen and are converted without changing anything.
- **Each filter is a chip** that opens on touching it and says what is set. The selectors of the
  lists (`ListToolbar`) and the order on the phone are buttons with a menu (`ChoiceMenu`), with a
  hidden field so that the list is still a form.
- **`Popover` in `@mixto/ui`**, on `@radix-ui/react-popover`, of the same family as the menus
  already used.

## Consequences

The rule of what can be added up lives on two sides: the engine says it in `agg` and the table applies it
(`combineOf`). A new aggregation stays as "—" until it is added there: a total is missing, but
none comes out wrongly computed. Without JavaScript, a list selector cannot be changed.

## Fixes from the review (27-Dec)

- The numbers of the filter chips are written with the format of the workspace, not with that of the language
  (ADR 0229).
- With a row cap without a rest row there is no filtered total: the rows that arrive are only the
  first ones.
- A progress with a chosen comparison that does not arrive stays as a value: the 100% of the
  column is not taken.
