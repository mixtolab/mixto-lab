# 0397. The desktop app looks for a newer version every hour and on coming back

Phase and task: The team, 1-Jan

Date: 2027-01-01. Status: accepted.

## Context

The app looked on opening and every four hours (ADR 0308). On a day with several versions, an app left open stayed
two behind for hours, while the versions were already published. The wait was one long sleep, which on a Mac does
not count the time the computer is asleep.

## Decision

- **Every hour**, by the clock: it is read every minute, so the time asleep counts.
- **Also on coming back to the window**, if ten minutes have gone by since it last looked. Before the first look,
  ten seconds after opening, coming back does not hurry it.

The rest of ADR 0308 stays: it does not interrupt, and **Check for Updates…** looks at once.

## Cost

A look is one small file asked from GitHub, which sends nothing about the person or their data.
