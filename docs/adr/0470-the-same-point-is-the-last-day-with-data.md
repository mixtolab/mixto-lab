# 0470. The same point is the last day with data

Date: 2027-01-02. Status: accepted. It completes the same point of
[ADR 0312](0312-a-comparison-is-calculated-like-the-figure.md) and [ADR 0431](0431-a-widget-over-a-model-is-compared.md)
in a question to a model.

## Context

A period in progress is compared up to today, so that half a month is not looked at against a whole one. What arrives at
night is always one day short: on the 15th there are fourteen days of this month, and they were compared with fifteen. The
fall was of nobody, the same for every store, and larger the closer to the start of the month.

On one page it was seen because two widgets said different things of the same sales. A row of figures compared two days of
the year before with the only one that had been loaded, and the line of below, which adds up the days that both have, with
one.

## Decision

- **The other period stops at the last day that has rows, if it is before today.** The engine already asks each table for its
  first and last day to compare it: it is not one more query.
- **Each table stops at its own.** What was sold is loaded up to yesterday and a goal is written up to the end of the month:
  each is compared with the same days it has.
- **Of the whole table, and not of what is filtered.** A store that stopped selling on the 10th did sell less. Its last day
  says nothing of what has been loaded.
- **The period that is told is the longest of those compared**, which is the only one almost always.
- **A table with nothing in the period stops at today**, as until now: there is no figure to be fair to.
- **A table with a piece of data every week or month stops at today too.** Its date is the first day of the week, and does not say
  up to which one it goes.

## Options that were left out

- Making the period chosen end yesterday. It is right only for whoever loads at night, and on the 1st it has no days.
- Leaving out of the current side what has no pair. The figure would stop being that of the period that the page says.

## Consequences

- With today half loaded, a whole day is still compared with half of one. Stopping at the same hour needs the hour of each
  row, and it is another decision.
- A widget over a dataset keeps stopping at today: the engine does not know which of its columns is the date of its rows.
- The goal of «this month up to today» counts today, which has not been sold yet. Both sides do, and the change is fair;
  the figure on its own is one day low.
