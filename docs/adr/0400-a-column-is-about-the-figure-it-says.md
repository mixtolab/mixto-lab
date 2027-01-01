# 0400. A column of a table is about the figure it says

Date: 2027-01-01. Status: accepted. It completes the change and the progress of a column ([ADR
0191](0191-table-widgets.md)) now that they are chosen on the page ([ADR
0399](0399-a-table-is-set-column-by-column.md)).

## Context

A column can say its value, or say it against another measure: how much it changed, or how much of its goal it is.
Its cells said that figure and everything else of the column was still about the value. Three rows of +34 % had
a total of 105,000. Sorted by that column, the rows went by what was sold and not by how much it changed. A
search for the percentage that was on screen found nothing, and a filter from 80 on a progress kept what
sold more than 80.

While a change was written in the code it was seldom seen. In the panel it is one choice away.

## Decision

- **What its cells say is the figure of the column**, for everything: its total, the subtotal of a group, the
  order, the search and the filter. One place works it out (`said.ts`).
- **The total of a change is the change of the totals**, and the one of a progress is how much of the whole goal the
  whole made. Never the sum of the values, nor the sum or the average of the percentages.
- **The panel asks for the total of what it is compared with** along with the others (`against` in the `totals`
  shape). If it did not come, as in a table written before, it is worked out from the rows when they are all here and
  they can be added up. If not, the total says that there is none («—»).
- **A fixed goal is the one of a row.** What several rows add up to is not a part of it, and is written as it is. An
  average, or a ratio, is said against it like a row.
- **The same field in two columns are two columns.** The order says by which of them it goes.
- **The decimals of a column are also those of its change.** Until now they did nothing in it. They are offered once there
  is something to compare with, like its format and which change is good: before that it says no figure. The sign of a
  change is always there, so it is not offered.

## Options that were left out

- Leaving the total of those columns empty. It is the figure people look for first.
- Averaging the percentages of the rows. A small row would weigh as much as a large one.
- Saying both the sum and the change. What is compared can be a column of its own, with its total.

## Consequences

- A table published before with a change or a progress shows another total, another order and, if that column had its
  decimals set, other decimals. What it showed was wrong, so its version does not keep it.
- The filter of a change is still not offered, as before.
- A rule that takes its tone from another column looks at the value of that one, and not at what it says.
- A change between percentages is in points, always with one decimal.
