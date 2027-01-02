# 0454. An arrow closes the space before it goes past another widget

Date: 2027-01-02. Status: accepted. It changes one point of
[ADR 0352](0352-a-widget-is-moved-and-resized-on-the-drawn-page.md): that one step up goes past the next widget, however
far it is.

## Context

On a page with a map and a gap over it, a row of figures was added and taken to the top with the arrows. The gap stayed between
the two. With the map chosen, one arrow up did not close it: the map jumped over the row. The gap went away only by changing
the order twice, and nothing on the screen said so.

## Decision

**One arrow up is the smallest step that is seen.** If the widget has space over it, it closes it, and the order stays. If it
touches what is over it, it goes past that one.

- **What rests on it goes up with it**, so closing one space does not open another under it.
- **Going past one that had space over it, it takes its place with that space.** So going down and coming back leaves the page as
  it was, and two groups stay apart.
- **It goes past one at a time.** A low one beside a tall one that it goes past stays where it is.
- **To one side it stays on its row** while what is over it there ends where it did. It used to go up too, which was a step that
  nobody asked for.
- **Down stays the same:** it goes past the next one, however far. A widget rests on what is over it, so there is
  nothing to rest on along the way.
- **With the pointer it is the same:** dropped in the space, it closes it; dropped over another, it goes past it.

## Options that were left out

- One row at a time. The space would be chosen by the row, and it takes as many presses as rows. Somebody who wants a space
  has nothing to press yet in either case: the grid closes upwards since ADR 0352.
- Closing the space when the other one is moved past. The one that was not touched would move for a reason that is not seen, and
  a space that somebody left between two groups would be lost.

## Consequences

Going past a widget that is far takes two presses instead of one.
