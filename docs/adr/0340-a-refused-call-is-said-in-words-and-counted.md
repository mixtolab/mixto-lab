# 0340. A refused call is said in words and counted on its row

Phase and task: issue #30

Date: 30-Dec-2026. Status: proposed, not reviewed. It adds to the screen of
[ADR 0318](0318-the-agents-screen-answers-who-gets-in-and-how-far.md). No migration, no dependency
and no route.

## Context

A call beyond the reach of its key does not fill the track of that agent (ADR 0318, point 2). An agent
whose calls were all like that read as "not used" on the list, while its detail showed them. In the
detail, the reason was the code the call was recorded with.

## Decision

**1. The row counts them, the track does not.** Under the last time of an agent goes how many calls of
the period no part of the track counts: those beyond its reach and those of a tool that does not
exist. All of them were refused. The track stays a drawing of what the agent did. A call refused inside
its reach was already counted there. Calls held back by a limit are not added: they are kept apart and
only for 24 hours, and the detail says them.

**2. Reasons have words in each language.** They live under `settings.agents.reasons`, by code. A code
without words shows as it is, and a test reads the tools for the reasons they refuse with, so that a new
one does not arrive without its words. A reason that a service lets through and nobody listed still
shows as its code.
