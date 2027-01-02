# 0410. A page shows a lot at once

Date: 2027-01-02. Status: accepted. It replaces the type and the heights of
[ADR 0222](0222-the-design-system-and-its-factory-values.md) and [ADR 0292](0292-the-page-controls-and-filters-follow-the-sample.md),
and the row of the grid of [ADR 0214](0214-the-scales-of-the-new-base.md). Colors, weights and corners stay.

## Context

A page with an indicator row and a line filled a laptop screen. Measured on a real page at 1440 by 900, 29 figures
were seen without scrolling. The causes were in the scale, not in any widget: a figure of 44 and three of 28 px,
labels of 14, 20 of padding in each card, table rows of 44 and a grid whose rows never went under 100 px. A
widget could only be made denser one by one, against its own theme.

## Decision

- **One large figure per widget, of 22 px.** It is the one the widget is about, and the largest thing on a page. A
  figure among others, such as each indicator of a row, is 14.5 and stands out by its weight.
- **What is read goes from 12 to 13.5 px**: labels 12, support 12.5, text and table rows 13, the title of a
  widget 13.5. The steps are half a pixel where a whole one would change the hierarchy.
- **Heights follow what they hold**: 28 for a table row, 30 for a control, 26 for the small one, 32 for a tab, 14 of padding
  in a card. What is touched with a finger stays apart, at 40.
- **A row of the grid measures at least 64 px**, and not 100. It is a minimum: a widget that needs more takes it.
  Pages already built keep their boxes, which become shorter in the same proportion.
- **The measures of a component go in multiples of 2.** With multiples of 4 there was nothing between a control of
  28 and one of 32.

## Options that were left out

- A third density, «dense», for whoever wants it. The comfortable one would still be what everyone sees first, and
  each widget would have to be looked at in three.
- To change each widget and leave the scale. The next widget would be born large again.
- To change the height of the boxes of each saved page. The grid is the same for all of them, and a page would stop
  looking like the one its author arranged.

## What it asks for

- A widget that draws a figure alone asks for `FIGURE_OF_PIECE`; one that draws several, for `FIGURE_ON_PAGE`.
- The size of the letters inside a chart is a setting of the theme (`chartFontSize`) and stays at 12.
