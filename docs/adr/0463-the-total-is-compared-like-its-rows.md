# 0463. The total is compared like its rows, and asked for while it is shown

Date: 2027-01-02. Status: accepted. It completes [ADR 0403](0403-the-whole-of-some-parts-is-asked-of-the-source.md) and
[ADR 0404](0404-what-is-gone-is-in-the-whole-of-before.md) for what is read from a model.

## Context

The total of an average, a ratio or a distinct count is not what its rows add up to: it is asked of the source. Over a model it
was asked for without the other period, so a table that compares said how each row moved and nothing of the total. And it was
asked for even when the total was not shown: one more statement, for each table, that nobody read.

## Decision

- **A whole over a model is compared with the same as its parts.** If the parts could not be compared, neither is the whole.
  If only the whole cannot, its figure of now still arrives.
- **A whole with the name of a shape that the panel asks for is that same figure**: it is needed only while the condition of
  that shape holds. The total of a table is not asked for with «show the total» off.
- **One the page already asks for by itself is not asked for twice.**

## Consequences

- A compared total costs what a compared row costs: one statement for each period.
