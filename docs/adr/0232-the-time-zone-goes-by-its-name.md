# 0232. The time zone of a workspace goes by its name

Phase and task: Review

Date: 2026-12-26. Status: accepted.

## Context

The settings accepted a zone written as an offset (`+05:30`): `Intl` reads it. The workspace zone
reaches the queries as `{{workspace.timezone}}`, and Postgres understands an offset with the sign the other
way round (the POSIX rule): a query ran shifted twice the offset without warning. An offset, besides,
knows nothing of time changes. The data model already rejects it (ADR 0227).

## Decision

- What is saved starts with a letter (`isZoneName` in `@mixto/core`): an IANA name or an alias
  such as `UTC`. Asking for the letter leaves out the two minus signs and any other form of offset.
- The zone reader keeps reading offsets, so as not to lose what is already saved.
- A migration moves the whole-hour offsets to the `Etc/GMT` name that says the same time (in
  those names the sign goes the other way round).
- Offsets with minutes have no name that says the same, and choosing one would be assuming a
  country. They stay as they are, the settings screen warns of it and does not let one save until choosing a name.

## What is assumed

That almost nobody has a saved offset: the screen list only offers names. Whoever has
one with minutes keeps the queries shifted until choosing a zone; nothing is lost.
