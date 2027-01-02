# 0462. A cut may go by another column of its table

Date: 2027-01-02. Status: accepted. It adds to version 3 of a data model ([ADR 0430](0430-a-model-knows-who-is-in-both-periods.md))
and to what the engine answers ([ADR 0237](0237-the-engine-that-computes-with-the-model.md)).

## Context

The days of the week came Friday, Monday, Saturday… on a heat map: the values of a cut go by themselves, and a name goes by
its letters. Sizes, age ranges, the stages of a sale and the months by name have the same problem. The table usually has the
column that says it (a number), and there was nowhere to say so. On the panel of a widget there was only «as they come» or «by
their total».

Every widget could have had a list to put its names in order. It would be said again on each one, and would say nothing of a
name that appears tomorrow.

## Decision

- **The model says by which column of its table the values of a cut go** (`orderBy`), and whoever builds it chooses it on the
  line of the column: «It goes by».
- **It holds everywhere**: for the order of the rows, for the one a question asks of that cut in either way, for ties, and for the
  column a page brings by itself (ADR 0368).
- **What a value goes by is of the value.** It is read from its table, apart from the figures and at the same time as them. If a
  value has several, it is the first.
- **The answer also says the order of its values** (`ordered`). With two cuts the rows go by the first one, and which value of
  the second one appears first says nothing. A heat map and the bars at 100 % use it where they put names «as they come», and a table,
  a donut and the one of ranges, where they go by name.
- **If the rows were asked for in another way, that rules.** A widget looks at how the rows come before using the order.
- **It costs no figure.** If that column is no longer there, or whoever asks cannot see it, the cut goes by its own values.
  The editor of the model says that it is missing.
- **Not for a date**, which already has its order.

## Consequences

- One more statement for each cut that goes by another column, to a table that is usually short. If it has more values than a
  response holds, the cut goes by its own values.
- The levels of a calendar of its own (`time.calendar`) cannot say it yet.
- A dataset without a model cannot say it: it is of the model, like the names.
