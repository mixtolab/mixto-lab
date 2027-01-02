# 0435. A period over a model is of its common date

Date: 2027-01-02. Status: accepted. It completes what a filter says it filters
([ADR 0325](0325-a-filter-says-which-column-it-filters.md)) and how a chart over a model is compared
([ADR 0431](0431-a-widget-over-a-model-is-compared.md)).

## Context

A model with a calendar has the day twice: as the common date, which is the date of each table of facts, and as a column
of the calendar those dates are joined to. A period chosen in the page, added over the day of the calendar, which is the one
with that name, was put in each chart as a column of its own. The figures were right. But comparing them with another
period said «choose the dates first», with the dates chosen in sight, because what is moved to compare is the
common date. It also read each table through the calendar, and a table kept by date was read whole.

And a control of a period asked for a table and a column, when what is wanted over a model is its date.

## Decision

- **The day a date is joined to is that date.** If the column of the control is the date of each table a chart measures, or
  what that date is joined to, the chart is filtered by the common date. The model already says it with its relations: no name
  is looked at.
- **The day of a calendar is the common date of every table with a date**, also of one that nobody joined to the calendar: a
  table of snapshots has its own, and a page with sales and stock left the stock with the figures of all of history.
- **A period without a column filters each chart over a model by its common date**, like it already filled the
  parameters of a dataset.
- **Another date of the calendar is still another date.** It filters by that column, and it can be changed for the common one in the
  panel of the control.
- **If a comparison cannot be made because the period is of another date, that is what it says.**

## Options that were left out

- Changing it in the engine, whatever the page says. A day that the calendar lacks would be counted or not without the question having
  changed.
- Comparing by the other date too. A model with two dates would be compared by one in a chart and by the other in the next.

## Consequences

- A saved page is not changed: it follows the common date once the control is connected again in its panel.
