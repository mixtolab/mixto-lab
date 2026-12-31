# 0362. The goal gauge, the 100% bars and the scatter are configured on the page

Date: 2026-12-31. Status: accepted.

## Context

[ADR 0329](0329-a-chart-is-configured-on-the-page.md) left the panel to be declared type by type
([#58](https://github.com/mixtolab/mixto-lab/issues/58)). The goal gauge, the 100% bars and the scatter
had none: on screen only their title could be changed. All their options have a control already.

## Decision

- Each of the three declares its `panel`, with every option in a section. No type gets a new version and
  no saved page changes.
- On the scatter, the value of a split is offered only when that split is set by hand, and the names of
  the quadrants and their counts only when both axes are split.
- The goal written on the gauge is offered always, and named as what it is: it counts only when the data
  brings none.
- The highlighted number stays without a panel. Its text may have several lines and the panel has only a
  box of one line, which would join them on the first key.

## Consequences

- A condition of a panel looks at options, not at slots: the list of groups of a scatter and how many
  groups it shows are offered also when no column groups the points, and the written goal of a gauge also
  when the data brings one.
- A box of several lines is what the highlighted number needs before it gets a panel.
