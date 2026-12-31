# 0325. A filter says which column it filters, and is connected

Date: 30-Dec-2026. Status: in force. The team approved on 30-Dec-2026 which widgets are ticked on
their own and that the page saves the column each control filters. Issue
[#84](https://github.com/mixtolab/mixto-lab/issues/84).

## Context

A control of a page writes a variable. A widget is filtered when its data reads that variable: a
rule in `data.shape.filters` or `modelData.filters`, a parameter of its dataset or, for the
comparison, `compare.against`. The gallery created the control and the variable and wrote none of
that, so what it added filtered nothing and said nothing. The same held for the comparison control,
for the active filters (no variables to show) and for a second control, which took the variable of
the first.

A control added before the widgets has nowhere to read which column it filters: a date range has no
data of its own.

## Decision

1. **The rules in the widgets are what filters.** The viewer, the server and the agents keep reading
   only those.
2. **The page document, version 7, adds `filtersBy: { dataset, column }` to a widget.** It filters
   nothing by itself. The editor reads it to write the rules in the widgets added afterwards.
   Converting an earlier one changes nothing: a saved page opens and looks as before.
3. **Ticked on their own:** the widgets of the same dataset, and those of a model whose dimension
   is that column for every metric they ask (for the common date, the date of every table they
   compute over). A column with the same name in another dataset does not show it is the same data:
   it is listed unticked and whoever builds decides.
4. **What is unticked stays unticked.** Only the act of adding connects: a new control to the
   widgets there are, a new widget to the controls that say what they filter.
5. **The comparison control** takes the widgets that already compare with another period and starts
   with the comparison they had, so that no figure changes on adding it.
6. **Every change is one of the operations of [ADR 0257](0257-the-changes-of-a-page.md).** An agent
   writes `filtersBy` and the rules with `widget.set`; there are no new operations.
7. **A control that no widget reads is named in the editor before publishing.** It does not block.
8. **Nothing names a widget type or a column.** A control is whoever writes a variable on change;
   what it can filter comes from the type of the variable and of the column.
9. **A parameter comes before a column.** A widget whose dataset has a parameter the control can
   fill reads the variable through it, and gets no rule on top, which would cut twice. It is the
   parameter that says it cuts the filtered column (ADR 0176), or is called like the column or the
   variable; a period also fills the only period there is. In the control's own dataset, the only
   parameter of its type too, unless it is called like another column. A period is one for the whole
   page, and a required parameter has to be filled, so both are connected in any dataset; an optional
   one with the same name, only in the control's dataset.
10. **Connecting does not move a figure.** The variable of the control starts with the value the
    parameter had: the one typed when adding the widget or the default of the dataset. A variable
    that was only there to fill that parameter goes away. A required parameter is never left
    without a value, and its tick cannot be removed.

## What it does not do

- Two datasets with different default periods share the period of the page: the first one
  connected gives its default.
- Saved pages are not changed. Their controls without rules are named in the editor, where they can
  be connected.
- The options of a control are not filtered by another control.
- The granularity control writes a variable that no shape can group by: a date is grouped by a
  written level, not by a variable ([ADR 0332](0332-a-dataset-groups-a-date-by-a-level.md)). Unless
  something else of the page reads it, it is named as filtering nothing.
- A yes-or-no column is filtered only by a control that writes yes or no.
