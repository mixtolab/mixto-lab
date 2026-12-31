# 0323. A line reads with any data

Date: 2026-12-30. Status: proposed. Asked by the team: a widget is a tool that reflects the data; it
does not assume what the data is about.

## Context

The line chart was looked at with temperatures, rates, response times, readings with gaps and very
small values, in light and dark, on a desktop and on a phone. With them:

- the marks of an axis with hours were written one over another;
- the last value of an average was written with all its decimals;
- the last values of two lines that end together were written one over the other, only in the built
  app: `echarts/core` registers what pushes them apart when it loads, its package does not declare
  that effect, and the bundler drops it. In Node, where the tests run, it was there;
- a reading alone between two gaps was not drawn;
- the legend said the technical name of the column and not its label;
- on a phone, an axis with long names could be left without any;
- the area under the line was filled by default over an axis that does not start at zero, which makes
  a small difference look large.

## Decision

- **A time axis says once what repeats**, like a date axis: the year where it changes, the day where
  it starts (or under the hour of the first mark), and only the hour in the rest. A mark that would go over another is left out. A date
  style other than the default is respected.
- **The last value of a line has the digits of the tooltip** and the abbreviation of its axis.
- **The layer registers `LabelLayout` itself.** A test runs the bundle, not the library of the test.
- **A point alone between two gaps is seen**, like the last one. The points of a line are always
  made, also on an axis with more categories than names.
- **A series is called by the label of its column.** If two have the same one, each says its
  calculation; if that does not tell them apart, the technical name does. It holds for lines, bars
  and the combo, which share it.
- **With no room for every name, one out of every few is written**, cut to the room of those few.
- **Line chart, version 4: without fill by default.** A chart made before keeps the one it had.

## Consequences

- All but the last are in the shared layers: they also change bars, the combo
  and any chart with a time axis.
- A line of what is compared, or of a goal, does not draw a point alone between two gaps: it has no
  points at all.
