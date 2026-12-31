# 0348. A line or band says which value axis it is measured on

Phase and task: Fix

Date: 2026-12-31. Status: accepted.

## What was happening

In the two-axis chart, reference lines and value bands always went on the first series of the left
axis. A goal for a line, measured on the right axis, was drawn at that number of the left scale.

## Decision

Version 3 of `combo-chart` gives each reference line and each value band an `axis`, `left` or
`right`. Each axis has its marks on its first series, so the chart layer measures them on its scale,
and a calculated line (average, median, minimum, maximum) is that of that series.

- What was made before says nothing and stays on the left, as it was drawn.
- Bands over the categories belong to no value axis. Annotations name a series and already follow
  its axis.
- The widgets with a single value axis do not get the option.
- With nothing drawn on the right axis, its marks are not drawn: they are not moved to the other
  scale.

Giving the line the place of a series instead of an axis was not chosen: the person thinks of the
goal as one of a scale, and a series that leaves would move it.
