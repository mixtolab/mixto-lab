# 0404. What is not there any more is in the whole of before

Date: 2027-01-02. Status: accepted. It completes when the whole is asked of the source
([ADR 0403](0403-the-whole-of-some-parts-is-asked-of-the-source.md)) and how a part is compared
([ADR 0264](0264-figures-say-how-much-they-changed.md)).

## Context

A widget that compares is given the rows of now, each with what it was worth before. A part that sold before and does not
sell now has no row, so nobody is told about it. Adding up the parts gave a whole of before that was too low, and a change
that was too good: a business that lost a channel worth 20 and won one worth 7 was said to have grown 7, when it had gone
down 13.

The whole was only asked of the source when the parts could not be added up. A sum can, so for a sum it was never asked.

With two cuts there was a second case. A cap of rows gathers the smallest into one line, and nobody knows which part each
one was of: every part came out smaller than it was.

## Decision

- **When it compares, the whole is asked with its comparison too**, also when the parts add up to it. What the whole of
  before has and no part says is what is not there any more.
- **The widget says it**, as one line of its own and as an empty stretch of the drawing. It does not say the names: it does
  not know them.
- **If that whole does not arrive, no whole of before is said.** The parts added up would hide what is gone.
- **When a cap gathers rows, what each part is worth is asked too**, also when it adds up.
- Without a comparison and without a cap, a sum and a count ask for what they asked before.

## Options that were left out

- Bringing the rows of before that have no row now. It changes what every widget that compares is given, and a table would
  show lines nobody asked for. If one day their names are wanted, that is the way, for all of them at once.
- Saying nothing and keeping the sum. It is wrong exactly when it matters: when something closed.

## Consequences

- A widget of parts that compares asks for one figure more. Over a dataset it goes in the same read; over a model it is one more
  question, which its saved copies answer.
- The total of a ranking that compares has the same fault: it adds up the rows it is given. It is not corrected here.
