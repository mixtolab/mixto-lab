# 0467. A widget says in which periods its sets are looked at

Date: 2027-01-02. Status: accepted. It completes the sets of a model
([ADR 0430](0430-a-model-knows-who-is-in-both-periods.md)) and the comparison of a widget over one
([ADR 0431](0431-a-widget-over-a-model-is-compared.md)).

## Context

A set is who has a figure in the period and in the one it is compared with. Each widget looked at it with its own
days and its own comparison, so the same choice at the top of a page gave different stores in each one: those open in
both years in the row of figures; all those open this year in a heatmap, which is not compared; those open also the
month before in a list that is compared with that month; and everybody in a line that shows all the history, because it
does not follow the days chosen above. Nothing on screen said so. In a page with a year of real movement, 84 of the 84 cells
of the heatmap and the 13 weeks of the line were of other stores than the rest.

## Decision

- **A question says apart in which periods its sets are looked at** (`setsPeriod`): in which days (`during`) and in which
  other ones (`against`). Its figures keep their own days and their own comparison. It is for its sets and for
  those its measures bring.
- **Without it nothing changes**: the sets go by the days and the comparison of the question. Each half that is not said
  is as in its figures.
- **The controls of the page say them**: the one with the days and the one with what the page is compared with. If the
  second says «none», the sets are those of the days alone, also in a widget that is compared by itself.
- **The editor writes it where it is needed.** A widget that looks at a set and is not compared, or is with another period
  than the one the control of the page says, starts with that one. One that does not follow the days of the page starts
  with them for its sets, and so does one that stops following them. What is already its own is not written twice. It is
  all chosen in its panel, beside the set.
- **It ends where the comparisons of the page end.** A day more or less would be other stores.
- **If those periods cannot be known** (no dates chosen, a rule that is gone), only the figures that depend on the set go
  empty, and it is said, as when a set cannot be known.

## Options that were left out

- Comparing the heatmap and not drawing it. It asks the source for figures nobody looks at, and a widget that is compared
  with another period still looks at other stores.
- Taking the periods of the page without writing them. What a widget shows would depend on something its document
  does not say, and with two controls there is no way to know which one.
- Telling it in a note under the widget. It explains the difference and leaves it there.

## Consequences

- The saved copies answer it: it is the same question about the set that the widget next to it already makes.
- A widget saved before keeps its figures until someone chooses the periods in its panel.
- A control does not count as filtering a widget only because its sets are of those days: it can still be connected to it.
- With a rule whose calendar the person cannot see, the widget says it has no access: who is in the set is not
  known, and there is nothing else to show.
