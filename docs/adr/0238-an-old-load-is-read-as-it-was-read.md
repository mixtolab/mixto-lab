# 0238. An old load is still read as it was read

Phase and task: Review

Date: 2026-12-27. Status: proposed. It corrects ADR 0224 in what was already saved.

## Context

Before ADR 0224 the decimal mark came set to "point", and "point" did not accept a thousands
separator. 0224 gave another meaning to "point" (the comma separates thousands) and kept what was saved. On
refreshing an old load, a `2,500` that before made the numeric column fail came to be read
as 2500, without anyone having chosen it. The review noted it.

## Decision (proposal)

- Two new options, which say what was done before: decimal mark `plain` ("Punto, sin separador
  de miles") and date order `iso` ("Solo año-mes-día").
- What was saved before 0224 goes to them on being converted (`readAsBefore`), save a chosen comma.
  It is not known whether "point" was chosen or came set, so it is read the same as then.
- If a value asks for another reading, the load fails as before and the warning says to choose the mark or
  the order. The person changes it in "Cambiar y cargar de nuevo".
- What the screen proposes on loading again comes out converted to today's version: before, the
  options were proposed as they were saved, and they would have been read with the new rules.
- Saved settings: version 5 for uploaded files and 4 for external files.

## What is assumed

That there are no loads made between 0224 and this change that have to be told apart: there are no
installations in use yet. If there were, an old load refreshed in that time was saved as
"point" with thousands, and it stays so; it is changed by hand.
