# 0437. The parts of a question are asked at once

Date: 2027-01-02. Status: accepted. It completes how a question to a model is calculated
([ADR 0246](0246-widgets-ask-the-model.md)) and how many queries one person can have running
([ADR 0114](0114-load-test-queue-and-limit-per-person.md)).

## Context

A question to a model is several statements: one for each table, one more for each in the other period, those that say who is in a
set. The engine asked for one, waited, and asked for the next. A row of eight figures compared with the year before, and
only with the shops that were open in both, was seven statements in a line over four million rows: each took less than a second
and the row took between three and nine. None of them needed the one before it.

Two of every three were also there only because an amount and a count of the same rows were asked for apart. The
currency of a measure went into what tells statements apart, also when it was written in the model and nothing in the statement
depends on it.

## Decision

- **What does not depend on each other is asked at once**: the sets of a question, the halves of each one, the tables, and the two
  periods. What does depend waits: the figures, for the sets they look at.
- **The same question always fails the same.** All are waited for, and of several failures the one that counts is the first in order,
  not the first to arrive. Whoever starts again with another place never does it with statements still running.
- **The engine does not count turns; whoever runs its statements does.** All the questions of a request share the same
  turns, those of the cap of one person. A page with many charts does not have more running than before.
- **An amount and a count of the same rows are one statement**, if the currency of the amount is the same in every row and it is not
  converted.

## Options that were left out

- A cap inside the engine, per question. Ten charts would be ten caps, and the queue of the connection would turn some of
  them down.
- The two periods in one statement, with a condition on each figure. It saves one reading when both are of the same year, but the
  source loses the range of dates with which it skips what it does not need to read.

## Consequences

- An amount that a summary could answer goes to the detail if it is asked along with a count the summary cannot answer. The
  detail was going to be read all the same.
- Whoever runs statements of the engine in one session has to give it one at a time: the tests do.
