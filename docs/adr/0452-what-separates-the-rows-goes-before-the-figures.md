# 0452. What separates the rows goes before the figures, also when it is added later

Date: 2027-01-02. Status: accepted.

## Context

A table started with its names and then its figures. But a cut added later went last, after five figures: the
name of each row was read at the end, it did not stay in sight on moving sideways, and to put it in its place it had
to be moved up one place at a time.

## Decision

- In a slot that takes both, **a new cut enters before the first figure**, whether it is touched in the list, put with
  the «+» of the slot or dropped there. A new figure goes last.
- What was said of each column, and what names one by its place, moves with its column.
- **The table draws its columns in the order that is written, at any width.** Under 620 px it used to put the texts after
  the figures, so a cut in its place was still seen last, out of sight.
- It is only where it enters: one dropped on another takes its place, and the order is changed in the panel as before.
- Only where the columns go one beside another and can be moved. What a text names has no order to read.

## Options that were left out

- Drawing the cuts first wherever they are. The order of the columns would not be the one that is written.
- Keeping the texts last on a narrow table unless they separate the rows. Whoever orders the columns in the panel would
  see another order, and would not know why.
