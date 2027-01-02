# 0472. A row of figures says its period once

Date: 2027-01-02. Status: accepted. It goes on from what is under each figure
([ADR 0422](0422-a-row-of-figures-is-born-dense.md)).

## Context

Eight figures of one query are compared with the same period, and each said it: «$10,029 M, 52 weeks before», «155,705, 52 weeks
before», eight times. Side by side each has some 150 px, so what it was worth was broken in two lines, and the row was taller for
saying the same again. What is read under a figure is what it was worth.

## Decision

- **With several figures compared with the period of the query, the title says it**, in the place it lends beside it
  ([ADR 0424](0424-the-figure-goes-in-the-line-of-the-title.md)): «against 52 weeks before». Under each figure goes only what it was worth.
- **Without what it was worth** (it is turned off in the panel), the cell ends in its figure and its change.
- **Each one says its own as before** if the cell has no title, if there is only one figure, or if any of them is compared with a
  measure of its own: then one period beside the title would be true only of some.
- The dates or how long before it is still go by «Show the dates» in the panel, and a whole period against one that goes on
  still says that it is whole.

## Options that were left out

- Cutting the line with an ellipsis: what would be cut is what says what it is against.
- A smaller letter: it is at the smallest that is read well.

## Consequences

- A cell with its goal under it now says what its change is against, which it had no room for.
