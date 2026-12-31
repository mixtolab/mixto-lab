# 0351. The layer keeps room for the library legend

Phase and task: F2

Date: 2026-12-31. Status: accepted.

## What was happening

The layer's grid reaches one theme space unit from the canvas edge (ADR 0194). The library draws its
legend without asking the grid, so in a chart without a grid of its own the legend came out over the
drawing: 33 px with 2 series, 73 px with 20 and 113 px with 20 in a box of 360 px (in a box of
460 px of height).

## Decision

On every full update of the chart, once the grid exists and before it is laid out, the layer works out
how much the legend takes and moves that edge of the grid (`packages/charts/src/legend-room.ts`). It is
a step of the library's cycle, so a resize, new data or another theme go through it without a second
drawing.

The legend is not drawn yet at that moment, so it is measured the way the library lays it out: icon,
gap and name, wrapping as words do. A lying legend keeps room at the top or at the bottom; a standing
one, at the side it sits against. At most 60% of the box is taken.

It applies only to an option without `grid` and without `margins`: those already say where the drawing
goes.

## Options not taken

- **Measuring the drawn legend and setting the grid afterwards.** A second drawing, and a chart resized
  by the library alone kept the room of its previous size.
- **The legend that scrolls.** Its height is one row, but it hides names behind arrows and writes its
  page number on its own, not with the workspace's format.

## What is assumed, and what happens if it fails

- **How the library lays a legend out (6.1.0).** If a new version changes it, `legend-room.test.ts`
  compares the drawn legend with the drawing and goes red.
- **A standing legend in the middle of the box** (the library's default position for it) is over the
  drawing on purpose of whoever wrote it, and no room is kept.
- **The buttons of `selector`** are not measured. No widget asks for them.
- A legend that does not fit in its 60% goes over the drawing.
