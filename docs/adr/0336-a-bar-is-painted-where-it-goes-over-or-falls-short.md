# 0336. A bar is painted where it goes over or falls short

Date: 2026-12-30. Status: accepted. The drawing was approved by the team before building it. It
changes how a bar chart is drawn by default (ADR 0192) and adds to its panel (ADR 0329). It uses the
columns of ADR 0339.

## Context

A bar chart said how much each thing was, by its height against a scale. How it compared was said by
another bar beside it, and the subtraction was left to whoever looked. With real data it also broke:
with many categories the bars disappeared, the category that gathers the others was called «-» and
left the rest without room, long names and the last date were cut, and the numbers of the axis were
skipped out of order.

## Decision

- **A bar against another amount leaves a piece, and that piece is what is painted.** What both have
  in common goes soft; what is over goes stronger, with a line at the level it is compared with; what
  is missing goes in gray. It is the same for another period, a goal, a level for all of them and two
  series that can be compared. Full color is only for the current date or for what someone chose.
- **Green and red are only for the figure of a change**, and only when whoever builds the page says
  which way is good. A bar over its goal is not good by itself: it may be an expense or a delay.
- **A column is never narrower than its figure.** When they do not fit, in this order: figures in
  thousands with the unit in the name of the row, shorter names at the side, days put together by
  weeks and months, bars that lie, and an axis. What a figure is in is never cut. Dates never lie:
  their order is what is read.
- **Bars that lie are a table**: a line per name, with its bar behind and its figures at the end. The
  name is read whole. It is sorted by any figure, and the ones that are not seen at first are said
  with what they add up to.
- **What gathers the others is not one more name.** By default its figure is said without a bar,
  because its bar would leave each one without room. It can go in gray, like the rest, or not be
  there; then the page says that it is missing.
- **What is not added up is not summed.** A rate for each name has no total: it is said how many get
  to what they go against. A date that is not over is not judged unless the page asks for it.
- **Everything is chosen in the panel**: the axes, how far they go, their titles, their names and the
  lines behind; the room at each side of the drawing; the color of each series, of what it is
  compared with and how strong the bars are; the names of the colors and the parts of a total; where the table of figures goes,
  on its own or beside an axis, which rows it has, what they are called and with how many decimals;
  what the others are called and how they go; and what is said on pointing at a column. The options
  the line chart has too are the same ones, with the same names. An axis always has its zero and its
  longest bar, whatever is written: a bar that is cut says another amount. Bars that lie are a table
  and have no axis beside them.
- **Whoever looks may move the level** if the page allows it, choose a column or a part, open a month
  or a week into its days, and go against another thing. None of it is saved.
- **A control is offered where it does something**, and nowhere else. A panel may ask for one condition or
  for another (`or`). What does not fit goes by itself to a table or to an axis, and the controls of
  that form come on choosing it.
- **No figure is on its own.** The level that is moved has its name beside its figure, and the parts
  of a total have theirs also when the list of them is not wanted.
- **It asks for four rows**, as the line chart does: with its figures over and under them the bars
  need one more to be as tall as before.
- **Version 3 of the type.** One made before keeps its axis, its colors and its bars: the conversion
  writes what it had. A test asks for the same drawing before and after for each kind.

What is over and what is missing is drawn by the chart layer (`pieces`), which also lets an axis be told how
far to go (`reach`). An axis reaches a goal over its data because the layer adds it as points that are not
painted (`in-view.ts`); their part of the library is loaded with the chart (ADR 0350). The figures, the
headline and the columns are shared with the line chart in `widgets-kit`; what a bar goes against is in the
bar.

## Consequences

- The faults of the axis were of every chart, and they are fixed in the layer: they change all of
  them.
- In columns nothing is drawn until the box is measured, as with the line.
- What was chosen while looking is lost on reloading.
- A page still compares with one period (ADR 0339).
