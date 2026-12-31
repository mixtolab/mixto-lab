# 0339. A line says its figures over its points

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
- **The axis starts at zero only if what moves is seen from there.** Values that vary less than a
  quarter of the way to zero are, from it, a flat line on top of a full box: then the axis stays
  close to them. If nothing moves there is nothing to see from close: it was a line in an empty
  plot, that began at a number of the library. Then it starts at zero, and the fill says how much
  there is. A fill says how much there is, so on its own it goes only over a zero. Whoever
  builds the page can say where it starts and whether it is filled. A stack always has its zero.
- **A value alone says nothing.** Without a scale, zero inside the plot is a line with its name like
  any other, and an axis that begins somewhere else says it in words. The number of its lowest mark,
  on its own at the bottom, was read as a mistake.
- **Straight or curved is chosen, and always obeyed.** A curve is level at each point, also at the two
  ends of each piece, so a stretch depends only on its two points and the bottom of a fill is the
  very line under it. The library does not level the ends: in a stack with a gap in one part the
  fill came off, and the layer draws the curve itself. Every widget that draws a line lets it be
  chosen: this one, the two-axis chart, and the sparklines of a card, a row of indicators and a
  table. In those four it is a new version of the type, and one made before keeps its straight lines.
- **The room around the drawing is chosen side by side**, from the edge of the card, in steps of the
  theme and not in pixels: they follow its space, and the figures keep over their points because
  the table takes the same ones. Two margins never leave a chart without a drawing.
- **A plot is as tall as it needs.** The type asks for four rows of the grid, and the rows of any
  widget are changed in its panel: its neighbors in the row keep the same height and what is under
  them makes room.
- **All that is seen is changed on screen.** Where the figures go and how many days are in each
  column; where the value axis starts and ends, what each axis is called and what is seen of it; how
  thick, filled or marked the lines are, their order, the color of each one and of what it is
  compared with; the words for the current, the previous and the difference; what the card says. A
  limit that would leave an axis upside down is not obeyed. Left untouched, each of them says
  «automatic», and what it would do.
- **A value axis may go beside the table**, in the room of the names. A line outside the limits of its
  axis is cut there, and is not taken to the edges.
- **Every sample of a line is drawn by one function**, for the legend, the table, the card and the
  summary: its color, its gray or its dashes are never at odds with the drawing.
- **The panel folds by section**, with the data open: with so much to choose, what there is has to be
  seen at a glance. A type declares, besides, what only makes sense while comparing (`compared`,
  beside the comparison), which color is a gray when left alone (`gray`) and conditions that several
  values meet, or several at once. A condition looks at the value that is in force, also when
  nobody has written it. **What would do nothing is not offered**: with a written minimum, where
  the axis starts is no longer asked.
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
- The colors are those of the palette of the workspace, which today is only read in its settings:
  another color needs that palette to be edited, not a color written in a chart.
- One value axis: two measures in very different units are looked at one at a time.
- The other charts follow one by one.
