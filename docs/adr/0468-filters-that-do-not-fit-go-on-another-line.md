# 0468. Filters that do not fit go on another line

Date: 2027-01-02. Status: accepted. It changes how the filter bar behaves when it is short of room
([ADR 0296](0296-the-published-page-looks-like-the-approved-sample.md)).

## Context

The bar draws its filters in one line, and when they do not fit, the line slides sideways. It was thought for a phone. With
seven filters it also happens at 1440 px: the last ones are past the edge, cut or not there at all. A computer draws no
scroll bar until something moves, so nothing says they exist, and with a mouse without a sideways wheel nobody gets to them.

## Decision

- **Where the bar has room for several filters, those that do not fit go on to another line.** All of them are in sight, and what
  is under the bar moves down.
- **On a phone it still slides.** There each filter takes almost a whole line: seven lines would push the page off the screen, and
  a finger slides it.
- **It goes by the width of the bar, not by that of the screen**: inside a narrow column it is a phone.
- **Beside some tabs it goes by the width of their line** ([ADR 0421](0421-one-line-over-the-page.md)). There the bar is as
  wide as what it holds, and measuring itself it would have no width.

## Options that were left out

- A «More filters» button. It hides what is filtering the page, and a page with seven filters hides them all day.
- A shade at the edge that says there is more. It tells, and a mouse still does not reach it.

## Consequences

- A page with many filters loses one line of height where they do not fit. Fewer filters, or shorter names, give it
  back.
