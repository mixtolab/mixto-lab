# 0431. A widget over a model is compared

Date: 2027-01-02. Status: accepted. It replaces point 9 of [ADR 0246](0246-widgets-ask-the-model.md), «a widget does not compare
periods yet».

## Context

The engine of the models compares with another period since ADR 0255, and a widget over a dataset since ADR 0264. A widget over
a model did not: it always asked without comparing. So whoever had done it the right way, with a model and its measures,
could not show on a page whether something went up or down, and had to go back to loose queries.

## Decision

- **It says it as a widget over a dataset does**: against the previous period, the previous year, a shift, a saved rule,
  what a control of the page says, or another of its measures. No parameter has to be named: the period that moves is the one of
  the date of the model.
- **It arrives in the same shape.** What the other period was worth travels beside the rows and not as more columns, so no
  chart has to learn anything.
- **Up to the same point** (ADR 0312) also holds here. A table that already has rows of days to come is not compared,
  because they would count on one side only, and it is said. The engine looks at the last date of each table for it, and only
  when the period has not ended.
- **It can be ordered by what it was worth, by how much it changed or by the percentage**, and the limit keeps the ones that come
  first in that order. In a question that does not compare it goes by the figure: whoever turns the comparison off still
  has an order.
- **It can look only at some sets** ([ADR 0430](0430-a-model-knows-who-is-in-both-periods.md)), named or chosen with a control.
- **A comparison that fails does not take the figures with it.** The same is asked without it, and the widget says what
  happened.
- **A measure that looks at the other period** (`CHANGE`, `COMPARED`) can go on a widget that compares. On one that does not,
  the page is not published, as before.
- **The whole of some parts is not compared**, as in a dataset.
- **A measure of the page still cannot look at the other period.** It is worth the same in every widget.

## Options that were left out

- More columns in the result, one for each thing that comparing brings. Each chart would have to tell them apart, and
  today they already know how to draw a comparison.
- Asking twice from the page and pairing the rows there. Permissions, currencies and distinct counts are of the engine.

## Consequences

- The document of a page goes to version 9. An earlier one says the same in it.
- An answer of the engine says what it turned out to be compared against, because a saved rule can be a shift or a calendar.
- A row that only exists in the other period is in the answer of a model, and it is not in that of a dataset: a store that closed is
  shown with what it sold before.
