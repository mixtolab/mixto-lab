# 0433. The comparison control offers a time before

Date: 2027-01-02. Status: accepted. It completes [ADR 0297](0297-comparing-is-one-switch-that-names-the-year.md) and
[ADR 0431](0431-a-widget-over-a-model-is-compared.md).

## Context

The control of a page offered three things: not comparing, the previous period and the previous year. Whoever lives
by the week compares with 52 weeks before, so that a Saturday goes against a Saturday: against the same date, a month
with five Saturdays loses to one with four and nobody did anything wrong. The page and its figures already knew how to do it
(`shift`), and the control even knew how to name it, but it could not be offered.

What it offered was also a list that could only be changed in the code.

## Decision

- **Version 3 of `control-comparison` also offers some time before**: how much and of what, days, weeks, months or years.
  The one that is proposed is 52 weeks.
- **The switch can also be that one.**
- **What it offers is chosen in its panel, one by one.** The list of versions 1 and 2 becomes one yes or no for each.

## Options that were left out

- A fixed «52 weeks before». A business that looks at four weeks, or at 90 days, would be left the same as before.
- Several times before in the same control. It would bring a list of pairs to the panel for something nobody has asked for yet.

## Consequences

- A control built before offers the same as it did.
- A page with a comparison that its control does not offer still shows it, chosen.
