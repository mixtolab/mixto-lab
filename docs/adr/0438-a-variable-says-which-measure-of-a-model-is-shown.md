# 0438. A variable says which measure of a model is shown

Date: 2027-01-02. Status: accepted. It completes touching a figure to draw it
([ADR 0423](0423-touching-a-figure-draws-it.md)), which until now worked only over a table.

## Context

The page people open to see how things are going has a row of eight figures and a curve: they touch a figure and the curve
draws it. Over a table it could be done. Over a model, which is where figures that come from several tables are (a rate of
two tables, a goal, only the shops that were open in both periods), it could not: what goes in a slot of a widget over a
model was always a name. The way out was eight charts, or a tab for each figure.

## Decision

- **What goes in a slot of a widget over a model, and what it is ordered by, may be a variable of type `field`**, as in a
  widget over a table. The measures it can choose are all in `measures`, so the page check looks at each one: that the model
  has it, that it can be cut that way and that it can be ordered by.
- **Only the chosen one is asked for.** The others are in the page so that they can be chosen, not to be read each time. What
  something else of the widget names is still asked for: what it is compared with, its order, what is passed to another page.
- **The panel of a row is the same one.** «On touching a figure» lists what is cut of the same source, a table or a model, and
  connects it. A column that only the row brings goes with its figure.
- **A figure that nothing joins with what a chart is cut by is said by its name**, before connecting them and not when the page
  is published.
- Changing something else of the chart (how often it is cut, its type) keeps the variable. Taking out the place of a
  variable takes out everything it could choose.
- A measure of the page that becomes one of the model is also so in the choices.

It goes in version 9 of a page, which has not been published yet.

## Options that were left out

- Asking for every measure and choosing in the browser. It answers at once after the first time, but a curve would read eight
  figures to draw one, and some of them are the expensive ones: distinct counts and what looks at a set.
- A variable also for what it is cut by. It changes what the rows are and not only which figure they show: it is another
  decision.

## Consequences

- Changing the figure is one question to the source, which is kept like any other.
- All the charts that a row draws can choose the same figures. If one of them cannot be cut like a chart, that chart cannot be
  connected while the figure is in the row.
