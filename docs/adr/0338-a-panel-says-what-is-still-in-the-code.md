# 0338. A panel says what is still in the code

Date: 2026-12-30. Status: accepted. It changes one part of ADR 0329: a type had its whole panel or
none.

## Context

Only the line chart had a panel. A type needed a control for every one of its options to have one, and
the table, the row of indicators and the two-axis chart have options no control can draw yet: the
settings of each column, of each indicator, the name of each bar. So nothing of them could be changed
on screen, not even whether a line is straight or curved, which is a yes or a no.

## Decision

- **A panel declares, in `code`, the options no control can draw.** The person sees everything else as
  in any panel and, at the end, the names of what is missing with the way to its code.
- **It is not a way out.** An option with a control is rejected there: it goes in a section. When the
  panel learns to draw one, its type stops passing until it is moved.
- **The indicator card has its whole panel; the row of indicators, the table and the two-axis chart,
  all but that.** What their data is made of is changed as in the line chart.
- **Marks are declared once** (`MARKS_PANEL`): goals, bands and notes have the same names and the same
  conditions in every chart that has them.

## Consequences

- Each option in `code` is work to do: a list whose elements hold lists (`columns`, `indicators`), a
  group (`members`, `steps`) and values by field in two slots at once (`barNames`, `lineNames`).
- Fields are added and removed only where the type declares its series. In the others the ones there
  are can be changed.
- The other types still take the person to their code.
