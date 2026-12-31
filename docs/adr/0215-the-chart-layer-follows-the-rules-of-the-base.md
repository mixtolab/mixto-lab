# 0215. The chart layer follows the rules of the base

Phase and task: -

Date: 2026-11-30. Status: accepted. It applies the "Chart
rules" of [ADR 0198](0198-redesign-of-the-page-and-its-widgets.md) with the measures of
[ADR 0214](0214-the-scales-of-the-new-base.md).

## What was happening

Charts already took their colors and their type from the theme, but their shape was the factory one of the
library: a point on each value, wide bars with a straight tip, the fill almost opaque, and labels that
stepped on each other in a narrow cell. The rules of the base existed as a drawing and as a measure
(`chartScale`), not in the layer.

## Decision

Everything goes in `packages/charts`, so it holds for each widget and for the declarative chart without
any of them writing style. What a theme of the library cannot say is settled in a stage that
runs after it distributes the colors, as was already done with the color of the lines.

### The line

- 2 px, with round joins and ends.
- **Of its points only the last one is seen**, with a ring of the background color. A theme speaks to the
  whole series, not to a point: the stage `line-end.ts` does it.
- The other points **are still there**, transparent. That way they can be selected with a click or a tap
  (ADR 0205) and they appear under the cursor. Removing them would have left the click on a point without effect.
- Each series has its end: a line and its projection show one each.

### The fill under a line

It goes at 10%, and **only on the line that asked for it**. It does not go in the theme: for the library, the theme
bringing the fill is asking for it, and all the lines came out with it; in the combined one it covered the bars and
received the click. The click walk found it. A stage clarifies it, on the series that brings
fill.

### The bars

- 24 px wide at most.
- Those of one same category go together. **The air between them, and between the parts of a stack, is
  their border**, of 1 px and of the background color: two neighboring borders give the 2 px of the base.
- **The tip is rounded at 4 and the base, straight on the axis.** A theme does not know which way a bar
  grows: the stage `bar-shape.ts` does it, which rounds at the top or at the right.
- A stacked bar has no tip: its parts go one on top of another.

### The labels

- The label of a **reference line** goes on its start, not on its end. The end is
  where the series finish and their marks go (a record, the last value): there they stepped on each other.
- The name of a **band** goes inside it, at the top. The factory one goes above, outside the
  grid, and the edge of the canvas cut it.

### The legend

That of the widgets, which goes in HTML, has a round sample.

### The tooltip

It lets the tap through (it already was so, ADR 0213): it is drawn over the points and could cover one.

## The combined chart with two axes: a written exception

The base says "a single vertical axis per chart". The combined widget (bars and line), which is already
in main, has two. There were two ways:

1. **Change the widget** to two charts one above the other, with the same category axis. It is the most
   faithful to the rule. It removes something already used and forces converting each saved page that has a
   combined one.
2. **Write a bounded exception.**

The second is taken, with these conditions:

- It holds **only in the combined one**, and only when its two measures have **different units** (an
  amount and a percentage). Two measures of the same unit go on a single axis.
- **The grid is that of the first axis.** The second does not draw its own: two grids do not coincide and one
  does not know which to look at.
- Each series carries its name in the legend, and the tooltip says the value of each with its format.

What is assumed: that whoever builds a combined chart wants to see the two measures in the same place more than
they care about the risk of reading a crossing of lines that means nothing. If the team prefers the
first way, it is a separate task with its document conversion; nothing here gets in its way.

The condition of different units **is not in the code**: today the widget accepts two axes with
any pair of measures. It is left for the task of indicators and the widgets against their piece.

## What the library does not reach, or was not done

| Rule of the base                                 | What happens                                                                                                                                | What is done                                            |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| The last value written beside the end point      | It was not done. The library offers it, but with several series the values step on each other and room has to be kept for them on the right | Left open; the value is read in the tooltip             |
| Label at the end of the line instead of a legend | It was not done, for the same reason                                                                                                        | The legend stays, with a round sample                   |
| Segmented bar instead of pie or donut            | The layer draws the pie and there is a donut widget in main                                                                                 | It belongs to the widget, not the layer: another change |
| The rounded tip of a bar with a negative value   | The stage always rounds towards the top or the right                                                                                        | It was not tested with negative values                  |
| The 2 px air between bars                        | It is the border of the bar, so the bar measures 2 px less than it says                                                                     | Accepted                                                |

## What was measured

- The 558 tests of the layer pass, with the new ones: the end point of each series, the fill only
  where it was asked for, the tip according to which way the bar grows, and the click on a point that is not seen.
- With an absurd theme, all that is drawn keeps coming out of the theme, also the ring of the end point.
- The 196 walks pass, including those of the click on desktop and on phone.

## What was not tested

- Bars with negative values, and lines with gaps in the middle.
- Each chart type of the layer in a screenshot: the line, the bars and the combined one were looked at
  (`docs/brand/rediseno/aplicado/728/`). The pie, the funnel, the radar, the tree and the others
  inherit the style, but were not looked at one by one.
- The declarative chart (task 16), which is not in main.
