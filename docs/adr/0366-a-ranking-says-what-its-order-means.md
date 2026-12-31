# 0366. A ranking says what its order means

Date: 2026-12-31. Status: accepted. The drawing was approved by the team before building it. It
changes how a ranking is drawn by default (ADR 0191), adds to its versions 2 (ADR 0296) and 3
(ADR 0311), and gives it a whole panel (ADR 0329).

## Context

A ranking list wrote each name with its value and a thin bar below. Each name took three lines, so few
fit. The figures were not in columns, so they were not compared at a glance. It did not say what one
looks for in a ranking: how few names make most of it, who went past whom, and what changed the most.
It took the order of the data as it was, and called good whatever went up, also a wait or a debt. It
could not be compared with another period, and its panel did not exist.

## Decision

- **One line per name, with its figures in columns**: its place, its value, how much it changed and
  its share of the total. The bar goes beside the name if it fits and behind it if not. A name is
  never cut: it goes on in another line. If the amounts are long, the change goes under the value.
- **Over it, what the list finds**: the total, how many names make half of it and what changed the
  most. If it cannot be added up, the highest and the lowest. If something is under zero, how many
  are. Pressing one marks its lines.
- **Nothing is said that the rows at hand do not prove.** With names missing, neither the places that
  each one went up or down nor what changed the most are said. An average has no half and no total.
- **The list puts its names in order**, from the highest, from the lowest or as they come. If not all
  of them arrived, the order they came in stays: the highest of those that arrived may not be the
  highest of all.
- **No change is good by itself.** Whoever builds the page says whether going up is good, going down
  is, or neither, which is what a new one brings.
- **It is compared with another period or with another measure**, such as a plan. With both, with the
  period.
- **Everything is chosen in the panel**, and it only offers what does something in the form chosen. To
  give a name its icon there, the panel learned a list that may be left without choosing: any widget
  can use it.
- **Version 4 of the type.** One made before keeps its lines, the order of its data and its green when
  it goes up: the conversion writes it. The compact look and the one with the bar below are still
  there to be chosen.

`Told`, the buttons that say a finding over a chart, leaves the combo for the shared layer.

## Consequences

- One made before that takes a comparison with another period also says it, with what it is against.
- Whoever looks may sort by the value or by the change, and see the names that did not fit in the
  limit. It is not kept: the page opens as it was built.
- With that new control, the settings of each indicator of a `kpi-row` could be drawn too, but in a
  loose list that would not say which value each one is of. A type may now say that a list goes by the
  fields of a slot (`byField`), and only then is it left in the code.
- Those that make half are counted from the highest. From the lowest that line is not offered.
- Two names with the same value keep the order they came in, and neither goes past the other.
- The bar behind the name does not mark where the value was before: there it would cross the name out.
