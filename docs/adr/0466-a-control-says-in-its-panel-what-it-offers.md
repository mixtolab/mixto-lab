# 0466. A control of the page says in its panel what it offers

Date: 2027-01-02. Status: accepted. It completes the panel of a widget
([ADR 0329](0329-a-chart-is-configured-on-the-page.md)) and does in the remaining controls what
[ADR 0433](0433-the-comparison-control-offers-a-time-before.md) did in that of the comparison.

## Context

The date range, the granularity, the list, the segmented control and the active filters said «this widget is still configured in
the code». Which shortcuts a date range offers is among the first things whoever builds a page changes: a shop that closes its
week on Sunday does not want «Last 30 days». It was a list, and the panel had no control for one: a list of loose values was
always one value for each field of a slot, such as the stroke of each line.

## Decision

- **A panel can say that a list tells which ones there are of a few values** (`picks`). It is shown as one box for each, in the
  order of the values, and the last ones it needs cannot be taken out.
- **Saying it is asked for.** A list by place that ends up alone in a section is still rejected: without the fields each one is
  of, it says nothing.
- **Every control of the page has its panel**, and none leaves anything to the code. A bar of filters and a section, which have
  nothing of their own, no longer send anybody to the code either.
- **What the browser draws by itself takes the color of the theme.** A checkbox came out in the blue of the system.

## Options that were left out

- One option with a yes or no for each value, as the comparison has. Eleven shortcuts would be eleven options, and a page that
  already has the list would have to be rewritten.
- A box where several are chosen from a list that opens. With few values, seeing which ones are not offered is worth more than
  the room it saves.

## Consequences

- The text is still written in the code. A test lists the types without a panel, so that another one is not left without it.
- A type that is not ours and has a list like these can say so and gets the same boxes.
