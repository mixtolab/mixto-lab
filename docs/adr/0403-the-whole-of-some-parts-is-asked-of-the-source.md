# 0403. The whole of some parts is asked of the source

Date: 2027-01-02. Status: accepted. It completes the shapes of a widget ([ADR 0193](0193-composition-and-relationship-widgets.md))
and what a rectangle says ([ADR 0204](0204-what-a-mark-label-says.md)).

## Context

A donut, a treemap and the 100 % bars show the parts of a whole. They are given the rows, already grouped, and they
added them up to know the whole. That is right for a sum and for a count. For anything else it is a figure that
does not exist: three stores with 14.36 %, 9.79 % and 16.66 % of late payments were a «Total» of 40.81 %, when it was
12.23 %. Nothing on the screen said so, and the widgets do not know what their data is about, so they could not
guess it either.

## Decision

- **A type says which whole its rows are parts of** (`wholes` in its data declaration): the whole of everything, or one
  for each group or each bar. It says it once, and no page has to be written again.
- **The server asks the source for it** with the same calculation, the same filters and the same permissions, and fewer
  cuts. Over a dataset it goes in the same read. Over a model it is one more question, which the saved copies answer like any
  other.
- **It is only asked when adding up may not give it.** A page of sums and counts asks for what it asked before.
- **An average, a lowest and a highest are never added up.** A distinct count, a ratio or a formula is added up only if its
  rows give what the source says: people who are each in one part do have shares.
- **What does not add up has no share.** The donut says the whole with its word («Average», «Highest», «Overall»), and each
  part says its figure. A rectangle says its name where it would say its share, and a group says its own figure. The
  100 % bars say that there is no 100 % and which chart serves.
- **What is below zero is in the whole without being drawn.** A refund has no area, but the total is what is left after
  it. The widget says how many there are and how much they take off, and then no part has a share: those drawn add up
  to more than the whole. It changes ADR 0193, which left them out of both.
- **What goes past the cap is counted, not put together**, because nobody knows its figure. The «Other» of the engine
  brings its own and is drawn.
- **If the source could not say it, no figure goes in its place.** The rows are drawn all the same.
- **A stack is added up over several rows only if all its parts are.** Until now the first one decided for all.
- **An agent is not given the wholes.** With them and the rows it could work out a part it was not given.

## Options that were left out

- Hiding the total when it is not a sum. It hides the mistake and takes away the figure people look for.
- Averaging the averages. A store with ten payments would weigh as much as one with a thousand.
- Letting whoever builds the page say whether it adds up. They would be asked something the data already says.
- Refusing these charts for such a measure. The size of each part still compares them.

## Consequences

- A page published before shows another figure in a donut of averages. What it showed was wrong, so its version does not
  keep it.
- The same goes for a donut or a treemap of something with refunds: its total goes down to what the source says.
- The 100 % bars still leave out what is below zero and say how many. They say no total, and each share is of what the
  bar draws.
- A treemap or a donut of a ratio over a model asks its source twice the first time.
- Comparing how much each part is of a whole that is not a sum takes another chart, and these three say so.
