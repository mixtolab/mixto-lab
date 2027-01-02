# 0424. The figure of a chart goes in the line of its title, with all it is compared with

Date: 2027-01-02. Status: accepted.

## Context

A line took three lines before its first date: the title, what the figure is of and the figure with one
thing it is compared with. With a goal and a previous period, only the one chosen for the drawing was
said. A month was written «1 Jan», or «1 Jan 2025» with two years, so 24 months did not fit and the
chart fell back to an axis without figures. And two fills over each other, that of the line and that of
what it is compared with, made a third color that was of neither.

## Decision

- **The title lends a place beside it** (`CellBeside`), besides its two ends (ADR 0311). The figure of a
  line, of bars and of a combined chart goes there: what it is of, the figure, and each thing it is
  compared with, with its stroke, its value and the change. It goes on in the next line only if it does
  not fit. What the title already says is not said again.
- **It is against everything it is compared with**, always in the same order. Choosing which one is drawn
  changes the drawing and not what is read. A goal is always drawn: it is a mark to get to.
- **Whole months and years are called by their name**, everywhere a period is said: «2025», «Mar 2025». A
  date that starts a month is that month in every table, with the year over all of them, or under each
  one if there are several.
- **A single fill**: that of the line, over a zero. What it is compared with has none, and with several
  lines there is none unless it is asked for.
- Every row of changes says with its color if it is good, and not only the one that is drawn.
- Beside a single line, what it is compared with has the same gray on an axis as in columns.
- **A new line, row of figures or figure is compared from the start**, if its data has a period to do it
  with: with what the control of the page says, with what the last widget that compares does, or with the
  year before. It is turned off in its panel. Over a table it is not when it goes by another date than
  that of the period, because the two could not be paired. Each type says it (`startsCompared`).
- **The year of some months goes once**, over the first of its months that is drawn. Under every month it
  was read as one more row of figures. Whoever draws the columns says it, because only there it is known
  which months were left out for lack of room.
- **A figure of some rows is compared with those rows of the other period, and it is called by their
  dates**: «12.8% in Dec 2025» beside December 2026, and not «in 2025», which is the twelve months. If it
  is not known which day goes with each one, it goes without dates.
- **A change of only a part of the rows says the two figures it comes out of**: with 62,764 in two years
  and 29,593 in the only one that can be compared, «+3,578» is of 33,171 against 29,593.

## Options that were left out

- A figure of another size for a dense page: one of 22 px fits in the line of the title.
- Saying only the change beside the title and the rest on pointing: what it is against is part of the
  figure.

## Consequences

- None of this is an option of a version: a page that is already published is drawn like this too.
- A line that was filled because it was several lines and nobody said anything is no longer filled.
