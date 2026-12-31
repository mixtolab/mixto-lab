# 0361. Bars and lines each have their drawing

Date: 2026-12-31. Status: accepted. The drawing was approved by the team before building it. It
changes how a combo is drawn by default (ADR 0192) and gives it a whole panel (ADR 0329). It uses the
columns of ADR 0339.

## Context

A combo put its lines over its bars with an axis at each side. Which line went with which axis was
left to whoever looked, and where they crossed meant nothing: it only depended on how far each axis
went. It joined with a line names that have no order, such as machines or shops. It did not say what
one looks for in it, which is whether the two measures have to do with each other. And the panel left
the names of the series in the code.

## Decision

- **Each measure has a drawing of its own, one over the other, with the same columns.** Its figures go
  over it, so none is read with the scale of the other. Whoever builds the page may put the lines over
  the bars, which first go on top, and how tall the lines are.
- **It says what they have to do with each other, with a count and not with an index.** Over dates,
  how many times both went up or down, or each its own way: «9 of 13 days». Over names, which one is
  the highest of the line, and whether its bar is the lowest. It is only said of the first of each,
  only if there is something to say, and never as a cause. What is foreseen, what has no value
  and what gathers the others are not counted. It can be turned off.
- **Points are joined only between dates.** Over names each one stands on a stem from zero. It can be
  asked for otherwise.
- **The bars go soft and one goes in full color**: the last date or, over names, the one the count
  talks about.
- **A line over bars has the ground around it**, so that it is seen on any color, and goes in the
  upper half unless its axis starts at zero.
- **Both measures are said large, and pointing at a column says both**, how much each moved since the
  one before and whether they moved the same way.
- **What does not fit goes to an axis**, as in the line and the bars. The names or dates then go once,
  under the last drawing. Instants always go on a time axis, because how far one is from the next is
  part of what is read; the two drawings start and end at the same ones.
- **Everything is chosen in the panel.** The panel of a widget may have more than one list of series,
  each with its slot, its names and its colors: here the bars and the lines. Adding one to the first
  list moves the colors and the notes that count places in the second. A panel with one list is
  written as before.
- **Version 4 of the type.** One made before keeps its only drawing, its two axes and its colors: the
  conversion writes what it had, and a test asks for the same drawing before and after.

Two strips that share columns (`strips`), the stems, the ground around a line and the second value axis
in a plot with columns are of the shared layers: another widget can use them.

## Consequences

- In a page already made two texts change: «Dashed: projection» now says since when it is an estimate,
  and the bar that gathers the others is called «Others» instead of «-».
- With several drawings the card goes over all of them, at the bottom. It covers part of the last one
  while a column is pointed at.
- Two drawings with instants start at the same place as long as what each scale writes fits in the room
  of the names. On a phone, a scale of more than about 14 characters, such as an amount in full with
  its currency, moves its own drawing. It is never cut.
- With instants there are no columns to point at: each drawing says its own measure on being pointed at,
  and the count cannot mark which ones it is about.
- Days are not put together in weeks or months as in the line: the count is of what is seen in each
  column. With many days it goes to an axis.
- The count needs two steps, or two names, and says nothing if they went one way as often as the
  other. It does not judge how much is a lot: 5 of 8 is said as it is.
- The colors, the figures and the two lists are chosen by whoever builds the page. Whoever looks may
  only ask which columns the count is about.
