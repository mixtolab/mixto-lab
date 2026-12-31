# 0204. What the label of a mark says: the value, the share or the name

Phase and task: F2 · 15

Date: 2026-11-29. Status: proposed, in another change. F2 task 15. It touches no sensitive paths.

## What was missing

Two widgets of task 15 write on each mark something that is not its value. The treemap
(ADR 0193) has the `labels` option: below the name goes the value, the share of the total
or nothing. The 100% bars write on each segment its share of the bar. The layer (ADR 0194)
always wrote the value, and an option cannot bring a formatter.

The first form of this decision was `tileLabel`, only for the tree, and the 100% bars
were left passing the share as if it were the value: the tooltip said "Web 25,0 %" and the real value did not
come out anywhere. That is a patch, and the same PR had it in one widget and avoided it in another.

## Decision

A single declaration of the layer for what the label of a mark says, and one for drawing a
stack in parts. The data of the option is **always the value**: the layer computes the share and the tooltip
says the value.

- `series[i].labelShows: "value"` (or nothing): in a tree and in bars, the value with the form of
  the series.
- `series[i].labelShows: "share"`: in a tree and in bars with `stack`, the share of the mark in its
  whole.
- `series[i].labelShows: "name"`: in a tree, only the name.
- `series[i].shareStack: true`: in all the bars of a stack, each bar up to 100%.

- **Each module says what its whole is.** What each one accepts is in a table
  (`LABEL_SHOWS_BY_TYPE`, in `option.ts`); the whole of each one, in two branches written by hand in
  `value-format.ts` (`stackTotals` for the bars, `tileText` for the tree). A rectangle is
  a part of the root of the tree (the first step of `treePathInfo`, which the library adds up from the branches),
  not of its group; a segment of a stacked bar is a part of its stack in that category: the sum of
  what its segments put, without the base of a waterfall (`spacer`), which is not a segment. The pie and the
  funnel, which come in another change of the task, add their branch in `value-format.ts` and their row in the
  table. A bar does not say only its name:
  its only name is the category, which is already on the axis.
- **A single rule for writing a share** (`packages/charts/src/share.ts`): percentage with one
  decimal (ADR 0173), and a part that is not the whole never reads "100,0 %" (99.96% reads
  "99,9 %"). The layer uses it on the canvas and the widgets use it outside it (`write.share` of
  `@mixto/widgets-kit/numbers`, the list of the donut): the same number reads the same in both.
- **`shareStack`**: the layer changes the drawn data for its share of the stack, and the tooltip, the
  "value" label and the summary for a screen reader keep the value of the option (also
  with the chart zoomed: the summary reads the place of the data in the whole series). All
  the series of the stack declare it or none, with numbers that are not negative, loose or with their row
  (`{ value, row }`, ADR 0205). It does not live together with `spacer` or with a mark the library computes
  (`type: "average"`): it would compute it over the drawn shares. The value of a series of that stack
  is written with its `valueFormat` or as a number, never with the form of the axis, which goes in shares. **The
  axis belongs to the widget:** that it go from 0 to 1 and in percentage is set by whoever builds the option
  (`widget-percent-bars/src/chart.ts`); the layer does not change it.
- **What cannot be split does not pass, in the whole stack**: if a series of a stack says `share`
  or the stack goes in parts, each data item of each series of the stack (except the base) is a number that is not
  negative. A text ("60") or a pair counted zero in the whole and its companion said a false
  "100,0 %"; a negative one does not compose. In a tree, the same with each node.
- **Without a whole to split there is no share, and nothing else is said in its place**: a segment of a stack
  at zero carries no label, and a rectangle without a share says only its name.
- **It is the only declaration that is not a yes or a no**, because they are three different things.
  `checkChartOption` rejects it where the module does not accept it; `declared.ts` removes both from the
  library.

## How it is checked

`packages/charts/src/declared.test.ts`: the tree says the four shares against the root and none
against its group (Costa is 0.3 of the total and 0.6 of its group); the 100% bars say the share of
their bar (each bar has another whole, so against the series or against all does not give the same),
draw the share and the tooltip says the value; neither of the two declarations reaches the
library; and the ways of declaring them wrong. `exact-values.test.ts`, with the real function: one
decimal ("33,3 %") and 99.96% that reads "99,9 %". The variants enter the tests of written
values and of drawing (`testing/variants.ts`). «Las pilas que dicen partes» (`declared.test.ts`)
tests what came from the second review of the contract: the companion that is not split, the negative, the
base that does not compose, the whole at zero, the form of the axis, the computed mark, `{ value: "3" }` without
`labelShows` and the summary with the chart zoomed. I checked that those of the
companion, the base, the whole at zero, the form of the axis, the computed mark and the zoomed summary give red without their fix.

## What is assumed, and what happens if it fails

- **That the root carries the total.** The widget gives each group with the sum of its parts. If an option
  gave a group a value different from the sum, the share comes out of that value: it is seen, nothing
  is corrupted.
- **That the axis tooltip passes to the series the place of the data** (`valueFormatter(valor, lugar)`,
  as the library does since version 5.5). If it stopped doing so, the tooltip of 100% bars
  would say the share; the test of the tooltip fails.
