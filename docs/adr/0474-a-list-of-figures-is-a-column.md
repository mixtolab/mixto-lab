# 0474. A list of figures is a column, and has the same decimals

Date: 2027-01-02. Status: accepted. It takes [ADR 0455](0455-a-column-of-figures-has-the-same-decimals.md) out of the table.

## Context

A table wrote all the figures of a column with the same decimals. A ranking beside it, of the same measure, read 1.1, 0.979 and 1.23,
one under the other, and so did the list of a donut or of a treemap. The rule was in the table, and each of the others had taken from
what is shared only that the figures have one size.

## Decision

- **The rule is of what is shared by the widgets** (`@mixto/widgets-kit/even`), and not of the table. `listWriter` gives what writes
  the figures of a list: one size for all and the same decimals.
- **The differences are a column of their own.** If all of them are round, they do not take the decimal of the figures.
- It is used by the ranking, and by the list of what is made of parts. What is read alone (an indicator, the total of a donut, what is
  said of a point) goes on with its own.

## Options that were left out

- A row of indicators. Its figures are side by side and are of different things: nobody looks for the larger of a margin and a count.
- The first look of the ranking, which pages made some time ago have. It is drawn as it was.

## Consequences

- A heat map has its own rule, since it is read in two directions and its cells are narrow.
