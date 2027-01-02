# 0481. The parts of a page do not wait for each other

Date: 2027-01-02. Status: accepted. It completes [ADR 0437](0437-the-parts-of-a-question-are-asked-at-once.md).

## Context

A table with its total is two questions: the rows, and the whole of what they are parts of
([ADR 0403](0403-the-whole-of-some-parts-is-asked-of-the-source.md)). The page asked for the rows, waited, and only then for the whole. The second one needed
nothing from the first: it waited to know the model, which was already there, and whether it could be compared.

Both also asked the source the same thing, who is in their set, one after the other.

## Decision

- **The whole is asked for along with its rows**, supposing that they can be compared. If they could not, it is asked again without
  comparing, so that it says the same as they do. That is rare, and then it takes what it took before.
- **All the wholes of a page are asked at once**, each question once.
- **What a page asks for twice at the same time is asked for once.** The key is the whole statement with its place and its
  permissions, and both are of the same person. Nothing is kept: once it is answered, whoever comes later asks again.
- **The cap does not change**: everything takes the turns of one person.

## Options that were left out

- Working the whole out from the rows. Different receipts, averages and a limit do not add up.
- Keeping the answer until the page ends. A page would hold the rows of all its charts at once.

## Consequences

- If the rows fail, the whole was asked for nothing. It was going to be asked the next time.
