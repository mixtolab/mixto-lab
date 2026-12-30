# 0297. Comparing is one switch that names the year

Phase and task: The team, 28-Dec

Date: 2026-12-28. Status: proposed. Asked by el equipo with the five features of the approved sample.

## Context

The sample has a switch in the filter row, «Compare with 2025». The engine already compares with
the previous year (ADR 0162) and the comparison control already writes it (ADR 0195), but as a row
of three choices that names no year.

## Decision

- **The same control, version 2.** `control-comparison` gains `look` (`segments` or `switch`) and
  `switchTo` (`previous_year` or `previous_period`). A control built before stays a row of choices.
  No new widget type: it writes the same variable.
- **The year is the one before the dates in sight**, never a fixed one. The server resolves the
  page's single date range in the workspace's time zone, with the same code that resolves it for
  the data, and every widget receives it as `period`.
- **No year is named** when the page has no single date range, or when the range spans two years:
  the label says «Compare with the previous year».
- **A comparison the switch does not offer** (from the address or the page) shows as on, under its
  own name. Turning it off clears it.

## Not decided

A switch for comparisons with a space's own calendar, or with a column the query already brings.
