# 0460. What a page asks for waits for room in the queue

Date: 2027-01-02. Status: accepted. It completes the limits per person
([ADR 0114](0114-load-test-queue-and-limit-per-person.md)) and the turns of a request
([ADR 0437](0437-the-parts-of-a-question-are-asked-at-once.md)).

## Context

A person can have a number of queries waiting on a connection, so that the queue is also for the others. Past it, the next one was
turned down at once. A page did not reach it, because it asked for everything in one request and that request has its own
turns. But a person looks at a page with more than one request: when a tab is opened, when a filter changes before the last
answer arrives, with the same page in two windows. Each one counts its own turns. In two of every four openings of a page with tabs, a
chart said that something had failed, and trying again was enough.

## Decision

- **What a page asks for waits outside the queue when its person already has their part of it taken**, and gets in when there is room.
  It does not take the place of anybody: the limit of how many wait in the queue is the same.
- **Its deadline is that of always.** If it runs out, it says that the person has too many at once.
- **A query on its own is still turned down.** Whoever launches it does not count how many, and waiting without a limit is what the limit
  avoids.

## Options that were left out

- A larger number. It is that of an installation, and with one more window the same would happen again.
- One count of turns for each person in the memory of the process. With several instances, each one would have its own.

## Consequences

- With a slow source, the last chart of a page may take as long as the deadline to say that it could not.
