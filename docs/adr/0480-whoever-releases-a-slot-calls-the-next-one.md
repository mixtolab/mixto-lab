# 0480. Whoever releases a slot calls the next one

Date: 2027-01-02. Status: accepted. It completes the queue of a connection
([ADR 0034](0034-cancellation-queue-and-concurrency.md), [ADR 0114](0114-load-test-queue-and-limit-per-person.md)).

## Context

A connection runs four queries at once and one person uses up to three of them. A page with nine charts asks for some twenty: most of
them wait. Whoever waited looked at the queue every 25 to 250 ms, and nobody told them that there was a slot.

Opening a page of Retail, the source worked for two seconds and the page took more than three: between one query and the next
the slot stayed empty for up to 190 ms.

## Decision

- **Whoever releases a slot calls one of those who wait on that connection**, and one on each connection where that person waits, because
  they also have one less.
- **Who takes the slot is still said by the sharing**, in the database and with its locks. Whoever is called looks; if the slot is not
  theirs, they call the one the sharing gives it to. Whoever takes one calls the others that also have one.
- **Whoever is called and leaves calls another.** So does whoever leaves the queue.
- **Nothing depends on a call.** They are made inside one process. With several instances, whoever waits in another one finds out on
  their next look, as until now.

## Options that were left out

- Calling everybody. Each one takes the lock of the person and of the connection: of sixteen, fifteen would do it for nothing.
- Having the one who releases hand out the slot. They would have to know the caps of whoever receives it, which are of their request.
- A notice from the database (`listen`). It does not go through what shares connections out
  ([ADR 0017](0017-serverless-deployment.md)).

## Consequences

- The caps and the order of arrival do not change.
- Two long queries of the same connection still take turns by their signal
  ([ADR 0118](0118-a-long-query-takes-its-turn-in-its-connection-queue.md)).
