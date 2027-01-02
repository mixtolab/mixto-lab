# 0473. Touching a row chooses in the filter the page already has

Date: 2027-01-02. Status: accepted. It goes on from touching a row
([ADR 0451](0451-touching-a-row-filters-the-page.md)), and changes one of the options that were left out there.

## Context

A page had a filter of chains above and a table of chains. Touching one in the table filtered the page by it, and the filter
went on saying «all». There were two values of the same thing: one in sight and another only in the table. Choosing another
chain above asked for what is of both, and the page was left empty without saying why. «Active filters», which is there to say
what the page is filtered by, did not list it either, and «Clear all» left it on.

ADR 0451 left out writing the variable of the filter because the table is usually filtered by it, and touching a row would
leave it with one. That is solved by what it already does with its own: the widget that is touched is not filtered by it.

## Decision

- **The panel offers the filters of the page that choose the same** as what is touched, each with its switch. It is known by the
  rules of a control: the same column of the same data, over a table or over a model. Of other data that calls it the same it is
  not offered: whoever builds the page cannot be told that they are the same.
- **On, what is touched is chosen in that filter.** It is a single value, and it is seen where the page is filtered. The
  widget stops being filtered by it, keeps all its rows and marks the chosen ones. What it filtered on its own is filtered by
  that filter, by the same column, and its own variable goes away.
- **It serves for a filter that takes several**: each touch adds one or takes it out.
- **Off, or if what is touched is not in the widget any more**, it is filtered by that filter as the others are.
- **A filter is not offered the widget in which its value is chosen.** It would be left with that alone.
- **What says or clears the filters of the page has those of what is touched**, also if they are connected after it. A figure
  that is touched to be drawn is not a filter, and is not in it.

## Options that were left out

- Doing it without asking when there is such a filter. Two lists of the same thing can be there on purpose: one to choose what
  the page is about, and another to look at a part. And pages that are already made would change on their own.
- Keeping both values and making the filter say them. It would say one thing and keep another, and whoever opens the link
  would not know which of the two they are changing.

## Consequences

- Pages already made go on as they were until the switch is turned on.
- The table does not say less when another is chosen above: it has all its rows, with that one marked.
