# 0302. The content of a cell arrives

Phase and task: The team, 29-Dec

Date: 2026-12-29. Status: proposed. Asked by the team: the page moves in the recording of the front
page and did not move in the product.

## Context

The viewer went from the grey shapes of the wait to the finished cell at once. Two things already
moved, on their own and at their own pace: the lines of a chart, which the library draws in a second
at an even speed, and nothing else.

A line with a value at its end was drawn twice: first across the whole width and then narrower, with
the room for that value. The library moves a chart from one drawing to the next, so the plot shrank
in full view during half a second.

## Decision

- **What is read first arrives first.** The figures count up, the line is uncovered from left to
  right with a point at its tip, the bars grow from the left and the rows come one after the other.
  All of it brakes on arriving. What goes across a cell arrives when the line passes by its place.
- **A widget only says what each piece is,** with `data-enter`: `figure`, `column`, `line`, `bar` or
  `row`. Every time and curve is in one file, `packages/widgets-kit/src/entrance.ts`. A widget that
  says nothing arrives whole. A chart waits for its cell with the same clock.
- **It plays when the cell is seen,** not when the page opens: what is further down waits for whoever
  scrolls to it. Once. Drawing again with the same data repeats nothing.
- **When a variable changes, the figures are there at once.** Whoever filters wants the new value,
  not to wait for it. Only the lines, the bars and the rows are redone, and faster.
- **The page always has the final value written.** The count is drawn over it from an attribute, so
  a screen reader, a search in the page and a copy never find a figure on its way. It does not go
  through values with another unit or another sign: they would read as another figure.
- **With reduced motion nothing travels, grows or counts:** a short fade on opening and nothing when
  the data change. On paper everything is in its place, also what was never seen.
- **Nothing is left behind.** It uses the browser's own animations and not a `style` attribute, which
  the content policy blocks (ADR 0058). At rest the page is the same as without motion, pixel by
  pixel in the charts.
- **Rows that scroll only appear.** Inside a table that scrolls on its own, a row fades in at its
  place and does not travel: a virtual list measures where its rows are.
- **A chart is drawn once,** with the room for the value at the end of its lines already in it. This
  holds for every chart, also outside the viewer.
- **A line is never left without its point.** The one that leads stays until the library brings the
  real one. A new size, another theme or other data take it away sooner, and then the real one comes
  at once.

## Consequences

An end-to-end test that measures positions right after opening a page would measure a piece on its
way. Those tests ask for reduced motion, as the ones that capture charts already did.

## Not decided

- Between one value of a variable and the next the grey shapes of the wait still show (ADR 0178).
  Keeping the former figures in view until the new ones arrive is another decision: it has to say
  that they are the former ones.
- An option of the workspace to turn it off. Whoever does not want motion already says so in their
  system.
