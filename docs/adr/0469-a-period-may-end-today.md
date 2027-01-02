# 0469. A period may end today

Date: 2027-01-02. Status: accepted. It extends the relative ranges of
[ADR 0195](0195-controls-events-and-navigation-with-context.md) and what [ADR 0312](0312-a-comparison-is-calculated-like-the-figure.md)
does with a comparison.

## Context

«This month» is the whole month, also on its second day. Comparing it with another period was already
solved: the other one stops at the same day. A goal was not. A goal is written for every day of the month,
so two days of sales were measured against the goal of thirty-one and came out at 7 %, with nothing wrong
in the data nor in the formula. Nothing that divides by what is planned could be looked at until the last
day.

A goal that stopped by itself at today would be worse: the model does not know which of its figures is a
plan, and «how much is left of the month» needs it whole.

## Decision

- **Three more relative ranges**: `week_to_date`, `month_to_date` and `year_to_date`. They go from the
  first day of the period in progress up to today, in the time zone of the workspace, so everything in the
  widget is of those days: what was sold, what was planned and what it is compared with.
- **The one before goes up to the same day.** Of a shorter month, up to its last one: the 31st of March
  is looked at against the whole of February.
- **They are shortcuts of the date control**, version 2, next to the whole period. Which ones it offers is
  still chosen in the panel, and one made before offers what it offered.
- **They belong to version 9 of a page and to 2 of what is remembered of it.** What was saved before is
  valid as it is. A parameter of a dataset keeps its own list, which is that of its document.
- **Every comparison the editor starts stops at the same point.** Two of the ways of adding a widget left
  that out, so on one page some widgets compared two days with two and others with thirty-one.

## Consequences

- Today counts as a whole day in the goal, and its sales are still coming in. A range up to yesterday would
  avoid it, but on the first day of the month it would have no days; it is not offered.
- A widget that compared with the whole period because it was added before this keeps doing so: its switch
  in the panel says it.
