# 0443. A bridge says what took a figure from what it was to what it is

Date: 2027-01-02. Status: accepted.

## Context

A figure went up by 370 and the page could say which branch rose the most and which one fell the most,
but not how all of them together made those 370. A table of changes has every figure and shows no way
from one to the other; a chart of bars for each change loses both ends. The usual waterfall is drawn
with what somebody typed, starts at zero (and then the causes are slivers between two towers) and puts
what does not fit in «Others» with a single net, where 400 up and 390 down are read as nothing.

## Decision

- **A new widget, `bridge`.** With something to compare with, it goes from what there was to what there
  is, and each cause starts where the one before it ended. With nothing to compare with, what is added
  and what is taken are steps that start at zero, and a subtotal can be put after any of them.
- **It always gets to its figure**, the one the source says. What there was before and is not there now,
  what went below zero, what the source had already gathered or cut, and what the rows inside a cause do
  not explain are causes too. For that the parts are also read as they came (`arrived`), and not only the
  ones that have a size.
- **It is a table**: each row is a cause, with its stretch and its figures. It is read with a screen
  reader, gone through with the arrows, and a name takes a second line before being cut. Dates stand one
  beside another when there is room for each one; with something inside them, they go in rows.
- **The scale follows the way, and the ends are two lines and not two bars**, so that nothing that is cut
  passes for whole. Zero is there when the way goes through it or comes near to it, and then the ends are
  bars. All the causes share it, folded and open: opening one does not move the others.
- **What does not fit is gathered with what it adds and what it takes apart**, and it is opened in its
  place. What goes before a subtotal is folded in it first. Dates are never gathered.
- **The full color is for what weighs**: what comes near to the largest of its side, if it is not small
  beside the other one. Green and red only when somebody said what is good.
- **What cannot be split is not drawn**: an average or a percentage has no causes that add up, and the
  widget says so. If it was asked to be compared and it could not be, it says it too: without what there
  was before, what each one is would pass for what it moved.
- Everything is chosen in its panel: the order, how many causes, the shape, the colors, zero, the
  figures, the names and what is said on pointing.

## Options that were left out

- Two bars from a zero that is not there, with a cut: whoever does not see the cut reads that it doubled.
- Steps made of several measures of one row (sales, cost, expenses): each step would be a field and not a
  row. It can be added to this widget without changing what it already does.
- A cause with an icon and its own color: the color here says which way it went.

## Consequences

- `Reading` has `arrived`, and the widgets that draw how much each part is keep reading what they did.
- Its options are version 1. It is compared from the start (`startsCompared`), if its data has a period.
