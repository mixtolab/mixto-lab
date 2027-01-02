# 0457. A widget can look before the period chosen

Date: 2027-01-02. Status: accepted. It completes how a widget asks a model
([ADR 0246](0246-widgets-ask-the-model.md)) and how it is compared
([ADR 0431](0431-a-widget-over-a-model-is-compared.md)).

## Context

«Its highest in 16 months» needs the 16 months. A page with a period chosen filters all its widgets by it, so the one that
says what is out of the usual received a single month and had nothing to say. Leaving it out of the filter made it look at
always the same days, whatever was chosen above.

## Decision

- **A question says how far back it also looks** (`before`), and the engine starts its period that much earlier. The rest of the
  question is the same: the other filters, the permissions, the snapshots.
- **Without a unit, it goes by the periods it is cut by.** A widget that changes from months to weeks is left with as many weeks. Not
  cut by any, it has none to bring.
- **It goes back by whole periods.** Half a week at the start would look like a bad week.
- **The answer says which days were chosen and since when it looked**, and the widget tells them apart. Only a type that does it
  declares it (`before` in its data), with how many it starts with. Any other would add up months that nobody chose.
- **The sets of a model keep looking at the days chosen.** Who can be compared is said by the period, and their past comes with
  them.
- **It does not go together with comparing with another period.** Each date would have two others to be looked at against.

## Options that were left out

- A filter of its own for the widget. It is what there was: it no longer follows what is chosen above.
- Two questions, that of the period and that of its past. The source is read twice, and the last one can arrive with data the
  first did not have.

## Consequences

- It is only for widgets over a model: a dataset with its own text decides its dates with its parameters.
- Without a start in the period there is nothing before, and nothing changes: it already looks at everything.
