# 0458. What goes beside a page gives way to it

Date: 2027-01-02. Status: accepted. It completes how the turns of a source are shared
([ADR 0114](0114-load-test-queue-and-limit-per-person.md)) and what a screen reads on its own
([ADR 0359](0359-a-table-opens-with-its-rows.md)).

## Context

The list of data beside a page says what each measure comes to, in all of its history, and what each column brings. Nobody
asks for it: it is there when the editor opens. Over four million rows, counting tickets took 17 seconds, and it took
the turns of the person who was building a chart: a row of five figures that the source answers in four seconds took
twenty, looking at «Loading data…».

The queue already had a class for what nobody waits for. It was only given to what runs with nobody in front.

## Decision

- **A figure beside a name takes its turn with the background**: at most half of the turns of its connection, and none of those of
  the person. What they are doing always has the other half.
- **Whoever calls says it** (`beside`), because it is known there: that nobody asked for a reading is not the same. The
  charts proposed on an empty page were not asked for either, and they are what the person is looking at.
- **Once asked for, it goes with the rest**: when the person says to read what costs, they are waiting for it.

## Options that were left out

- Not calculating all of history. It is what says whether a measure is right when it is chosen, and it is kept for ten minutes.
- An order of importance inside the queue. The half of the background is already tested with several people and instances, and
  here it gives the same.

## Consequences

- With the connection full of refreshes, the figures of the list arrive later.
- If a chart asks for exactly what the list is already calculating, it waits for that answer, as before.
