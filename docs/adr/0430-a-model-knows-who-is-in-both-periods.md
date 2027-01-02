# 0430. A model knows who is in both periods

Date: 2027-01-02. Status: accepted. It completes the contract of a model ([ADR 0225](0225-data-model-contract.md)) and its
comparison with another period ([ADR 0255](0255-comparing-periods-in-the-model.md)).

## Context

A business with thirty more stores than last year sells more. Whether it is doing better is another question, and the one
people decide with: how much the stores that were open in both periods sold. The same goes for the customers who bought in both, the
machines that ran in both or the schools that reported in both.

None of it could be said. A filter names its values one by one, and here nobody knows them beforehand: they depend on the period
that is being looked at. A formula cannot either, because it works out a figure for each row of the answer and not who goes
in it. The way out was to write it in the query of a dataset, with the two periods inside: then the page cannot
change them.

## Decision

- **A model has sets.** A set is some of the values of a dimension: those that have a figure of a measure in the period
  that is looked at and, if the question compares, also in the other one. It has a name and a description, and nothing of what it is
  about is written in the engine.
- **They are used in two places.** A measure can look only at some sets, and then it goes next to the same one without
  them. A question can too, and then all its figures do.
- **Who is in a set is asked first, as one more question**, with the same dates, the same comparison, the same permissions
  and nothing else of what is filtered. A store that did not sell one brand is still a store that was open.
- **A short period is looked at from further back** (`atLeastDays`): on a holiday almost no store sells, and that does not
  make them closed. The answer says which days it looked at.
- **Zero is not having it.** Something sold and returned left nothing.
- **Who has no value is in no set.** A sale without a store is of none of them.
- **The measure of a set is a plain one**: without another set, another period or a running total. Who is in it would
  depend on itself or on the order.
- **If whoever asks does not see what a set is made of, its figures do not reach them.** Otherwise they would say
  something of what is not seen.
- **If a set cannot be known, its figures go empty and it is said.** Never as if everyone or nobody were in it.
- **Up to ten thousand values.** They go to the source as a filter.

## Options that were left out

- A switch of «comparable stores» in the comparison. It would have had a store and a sale written inside.
- Working it out in the source with a condition inside each statement. A model can read each table in a place of its own, and
  the statements of the engine would no longer be the usual ones.
- Dropping from the answer the rows without a figure in both periods. It only works when it is cut by that dimension: a total would
  still have everything.

## Consequences

- The document of a model goes to version 3. An earlier one says the same in it.
- A question with sets makes one more question for each of them, or two if the period is a short one. The saved copies answer
  them like any other.
- A set is not a filter of who was there before and is not now. That is another question, and it is not in this decision.
