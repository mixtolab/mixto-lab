# 0455. The column, and not each cell, says the decimals and the place of its figures

Date: 2027-01-02. Status: accepted. It refines [ADR 0261](0261-averages-are-written-short.md) for a table.

## Context

Without chosen decimals each figure was written with its own: an average with two at most, and under one with three significant
digits. Alone it reads well. In a column it read 1.1, 0.979 and 1.23, one under the other: the points do not line up, and the one
with the most digits looks like the largest. The total could be written in yet another way.

The same happened with the place. A figure, its bar and its change shared one cell, and each row gave them room by how long its own change
was: beside «-100.0%» a figure ended 39 px before the others of its column, and the total 136 px after them.

## Decision

In a table, **the decimals are of the column**: the same for its rows, its groups and its total, looking at all of them and not only at
those on the screen, so that they do not change on filtering, sorting or going to the next page.

- **Who chooses them rules**, in the dataset or in the widget. An amount goes with those of its currency.
- **A figure that comes out of a division takes those of the largest of the column**: two, or if it does not reach one, three
  significant digits. It is one more if that keeps a figure that is not zero from being read as zero.
- **Never more than some figure needs**: a column of whole numbers has none.
- **A datum loses nothing**: they are as many as the one that brings the most, up to ten, which is the most a column can have.
  The noise of adding in a computer is not counted.
- **A shortened figure** has one at most, as before, and the column says whether they all have it: «40.0M» over «29.9M», and «40M» over
  «13M». It is asked of what is written, and not of the size, since each language shortens in its own way.
- **What it is compared with** (a goal) is another column, with its own.

And **the place is of the column too**. A figure with its bar, and its change, have a cell each, in the rows, the groups and the total,
under one name that covers both. The browser gives each the width of the longest it has: none is written. A total has no bar and leaves its
room, and says how much the whole changed, if that is known. In the first column they stay together, since it is the one that is fixed.

## Options that were left out

- The decimals of each figure, lined up by the point with blank space. The column is wider, and the one with the most digits still stands
  out.
- As many as the figure with the most, also for a division: 1.100 and 1.230 for one that is under one.
- A fixed width for the change. It is too much for a column of «+1%» and too little for one of «+9,900.0%».
- Writing it in the engine, in `divided`. The engine does not know which figures are read together.

## Consequences

- A small figure among large ones loses digits: 0.0512 beside 12 reads 0.05. Who needs them chooses the decimals.
- Among shortened figures, one that is not shortened by its language goes with a decimal too: «53.0» under «1.2K».
- A row of indicators writes each figure alone, as before. The lists of other widgets follow this rule since
  [ADR 0474](0474-a-list-of-figures-is-a-column.md).
