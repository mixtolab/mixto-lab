# 0467. A widget says in which other period its sets are looked at

Date: 2027-01-02. Status: accepted. It completes the sets of a model
([ADR 0430](0430-a-model-knows-who-is-in-both-periods.md)) and the comparison of a widget over one
([ADR 0431](0431-a-widget-over-a-model-is-compared.md)).

## Context

A set is who has a figure in the period and in the one it is compared with. Each widget looked at it with its own
comparison, so the same choice at the top of a page gave different stores in each one: those open in both years
in the row of figures; all those open this year in a heatmap, which is not compared; and those open also the
month before in a list that is compared with that month. Nothing on screen said so. In a page with a year of
real movement, the hours of the week added up sales of stores that the rest of the page had left out.

## Decision

- **A question says apart in which other period its sets are looked at** (`setsPeriod`), and it does not compare its
  figures with it. It is for its own sets and for those its measures bring.
- **Without it nothing changes**: the sets go by the comparison of the question, and without one, by its period.
- **A control can say it**, the same one that says what the page is compared with. If it says «none», the sets are those of
  the period alone, also in a widget that is compared by itself.
- **The editor writes it where it is needed.** A widget that looks at a set and is not compared, or is with another period
  than the one the control of the page says, starts with that one. One that is compared with it has it already, and
  it is not written twice. It is chosen in its panel, beside the set.
- **It ends where the comparisons of the page end.** A day more or less would be other stores.
- **If that period cannot be known** (no dates chosen, a rule that is gone), only the figures that depend on the set go
  empty, and it is said, as when a set cannot be known.

## Options that were left out

- Comparing the heatmap and not drawing it. It asks the source for figures nobody looks at, and a widget that is compared
  with another period still looks at other stores.
- Taking the comparison of the page without writing it. What a widget shows would depend on something its document
  does not say, and with two controls there is no way to know which one.
- Telling it in a note under the widget. It explains the difference and leaves it there.

## Consequences

- The saved copies answer it: it is the same question about the set that the widget next to it already makes.
- A widget saved before keeps its figures until someone chooses the other period in its panel.
- With a rule whose calendar the person cannot see, the widget says it has no access: who is in the set is not
  known, and there is nothing else to show.
