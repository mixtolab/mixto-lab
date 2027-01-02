# 0479. Each value is looked at once, and no more than it needs

Date: 2027-01-02. Status: accepted. It completes what is grouped at the source
([ADR 0226](0226-large-tables-are-summarized-at-the-source.md)).

## Context

Before adding a column up, the engine makes the source check each value: that a number is finite, that a text is compared by its
bytes. Each check is small and runs once per row. Measured over the 305 thousand rows of a month:

| What the source does                                      | Before   | Now    |
| --------------------------------------------------------- | -------- | ------ |
| Check that a number is finite                             | 12 ms    | 3 ms   |
| Give back a text as it is                                 | 29 ms    | 1 ms   |
| Count the different receipts of each shop, with five sums | 532 ms   | 242 ms |
| Look for which dates a table of stock has                 | 1,325 ms | 75 ms  |

A column that a formula only read was checked twice, and a text was worked out in every place that named it: in what reads it, in
its join and in what groups by it.

The server also compiled almost every query to machine code. It spent more in compiling than what it won back, in a month (15 to
35 %) and in two years.

## Decision

- **Each source says its cheapest check** (`finiteNumber`, `exactText`). The one of Postgres looks at the header of a number and does not
  rewrite what is already text.
- **A formula that is only a column uses the value already checked.**
- **Different values are counted in two steps** where the source counts them by ordering (`ordersToCountDistinct`): first it groups by the
  value, and then it counts. Not when the partial sums would change the result (approximate numbers), nor with two different
  columns counted at once, nor without groups and with sums, where it was measured to lose.
- **A text is calculated once per row** where the source copies its calculation (`repeatsExpressions`). Only when nothing outside the dates
  filters: the barrier would hide from the source the index that finds those rows.
- **Repeated keys are looked for in the photos a figure uses**, and not in all of them to know which dates there are. A repeated row
  does not add a date.
- **The queries of the engine are not compiled to machine code** (`jit = off`), only in its own transactions.

## Options that were left out

- Taking out the checks. A single «not a number» turns a total into nothing, and a text compared with the rules of its column
  joins two that are different.
- Keeping the answers. It hides the cost from the second person and not from the first
  ([ADR 0476](0476-what-a-model-answers-is-kept-by-its-statement.md) is still there, for whoever chooses it).

## Consequences

- A repeated key in a photo that no figure reads no longer stops the question. In the ones that are read, it still does.
- A new connector works without declaring any of this: it reads as it did until now.
