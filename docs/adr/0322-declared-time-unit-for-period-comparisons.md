# 0322. Period comparisons use the declared time unit

Date: 2026-12-30. Status: proposed.

## Context

Adding a third Monday to a daily result changed the other two comparisons from missing to +100%.
The engine selected the offset with the most matching rows. It also dropped the clock time if
every returned instant started its day. Filtering or limiting the rows could change both decisions.

## Decision

Page version 5 adds an optional `compare.unit` to each dataset result, including additional results.
It describes the points already produced by the dataset. The comparison rule in `against` still
selects the period. For example, `{"unit":"week","against":{"kind":"previous_year"}}` compares
weekly buckets across years. A single granularity variable bound to the dataset supplies the unit
when the result leaves it out. The shape thread receives both choices in one plan for raw rows,
formulas and summaries computed at the source.

- Without a unit, dates match by calendar date. Instants match by local clock time and occurrence
  in the workspace zone. A declared day can start after midnight. Missing dates such as February 29
  have no counterpart. A custom calendar always supplies its own pairs.
- Only a declared week rounds the shift to a fixed whole number of weeks for the range (ADR 0312).
  The label is the first day of the bucket, on any weekday. A year goes back 52 weeks, including
  from week 53. A partial week must contain the same weekday offsets on both sides, also at the
  cutoff of an ongoing period. A shift that rounds to zero weeks has no counterpart.
- Month, quarter and year buckets require a shift by a whole number of their units. An incompatible
  shift reports a date alignment error independently of whether any rows happen to match.
- Model questions keep ADR 0255. They pair individual dates before grouping by the requested
  level and model calendar, including on saved copies and compatible summary tables.

## Existing pages

Versions 1 through 4 open without inventing a unit. A formerly inferred weekly comparison can now
show missing values. Only the editor preview suggests Week when the dates look weekly. Choosing
it edits the draft. Save and publish to restore weekly comparisons for readers. A daily series of
instants that depends on the start of the local day can explicitly select `day` in the document.
The hint never changes the calculation.
