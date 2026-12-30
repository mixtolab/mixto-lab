# 0335. A line says its figures over its points

Date: 2026-12-30. Status: accepted. The drawing was approved by the team before building it. It
changes how a line chart is drawn by default (ADR 0192) and adds to its panel (ADR 0329).

## Context

A line chart drew a curve and an axis. To know how much there was on a day, a person followed the
mark to a scale, or put the pointer on each one; how much it changed was not said anywhere. With a
comparison there were two curves and the subtraction was left to whoever looked.

## Decision

- **The date, the point and its figures share a column.** The figures are a table, for whoever looks
  and for a screen reader, and the plot takes the same columns: both split the same room evenly.
  Under the plot goes how much each value differs from what it is compared with.
- **What is said over it is chosen by whoever builds the page**: the total or the last value, all the
  lines or one at a time, the difference as an amount, a percentage or both, which way is good and
  which days are told apart. Nothing is taken for granted from what the data is about: by default no
  change is good or bad, and no day is different.
- **Only what declares that it adds up is added up.** An average has no total: its last value is said,
  with its date. A difference counts only the rows where both sides are known.
- **Figures that do not fit are never cut.** Days are put together by weeks, by two or by four, only
  when each row is one day after the other and the measure adds up. Months are not guessed from the
  rows (ADR 0330). All the groups are as long and the last one ends on the last day; the days left
  over go first, and without room their column does not tell its figure: added to another it would
  look like more. If they still do not fit, the chart goes back to its axis. An instant always goes
  on an axis, which says how far one is from another.
- **A gray or dashed line is what the line before it is compared with** when they are seen one at a
  time. What a goal is the goal of cannot be known from its name or its values; the order is chosen
  by whoever builds the page. In another unit or currency there is no difference to say.
- **Whoever looks chooses what is drawn**: a row «vs …» puts that comparison behind the line, and a
  measure at the foot takes the place of the one that is seen. It is not saved.
- **An area starts at zero by default**, so that its height says how much there is. A stack with a
  gap in only one of its parts goes straight: a curve would come off the one below.
- **Version 6 of the type.** One made before keeps its axis and how it was drawn: nothing in a page
  moves on its own.

The columns, the card and the measuring live in `widgets-kit`, for the next charts; what a figure of
a line is, in the line. The chart layer only learns to share its columns (`columns`).

## Consequences

- In columns nothing is drawn until the box is measured. What is written arrives with the page only
  after the first frame.
- A page can compare with one period. Saying «previous» and «a year ago» at once needs the query to
  bring both.
- Grouping dates by month needs the dataset to declare its level.
- The other charts follow one by one.
