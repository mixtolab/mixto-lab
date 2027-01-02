# 0434. A control says what it starts with, and what it filters is in its panel

Date: 2027-01-02. Status: accepted. It changes where what a control filters is seen
([ADR 0325](0325-a-filter-says-which-column-it-filters.md)).

## Context

A page over the sales of a chain of shops has to open on this month against 52 weeks before. Each control was added
with a value to start with that the editor chose, and changing it was only possible in the code: whoever builds the page
without writing code left everybody choosing the same two things every morning.

And what each control filters was in a panel over the drawing, always open, with a row for each one. Above it went a
warning for each control that filtered nothing, also on a page that did not have any chart yet. With seven controls,
both took the whole screen and the page was not in sight.

## Decision

- **What a control starts with is chosen on the page, in the control itself**, and its panel keeps it: «Start with this
  month». Whatever the control writes, a period, a name, a comparison or a set, it is chosen in the same way as whoever
  reads the page will.
- **What it filters goes in its panel too**, like everything else of a widget.
- **The controls that filter nothing are named together, in one warning**, and only when the page has something that
  could be filtered.

## Options that were left out

- A list of periods, another of comparisons and another of names in the panel. They would be the controls all over again, and
  one would always be behind the other.
- Keeping what is chosen when the page is saved. Whoever looked at one shop while building would leave it chosen for all.

## Consequences

- To know what every control filters one goes through them one by one.
- The address of the page and what each person had kept rule over what it starts with, as before.
