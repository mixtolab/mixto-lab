# 0223. Each column says its currency or its unit

Phase and task: The team, 26-Dec

Date: 2026-12-26. Status: in PR. Approved by the team.

## Context

With ADR 0229 the country of numbers and dates is chosen in the workspace, but the currency was still
only one for the whole workspace and a number could not say what it is measured in. A dataset with amounts in
dollars in a workspace in pesos was written wrong, and a year came out `2.026`.

## Decision

The dataset definition moves to version 4. Each column adds:

- `currency`: the currency of an amount (ISO 4217). Only with the currency format. Empty, that of the
  workspace.
- `unit`: free text of up to 16 characters (`kg`, `km`, `cajas`). Only with the number format; it goes
  after the number, with a hard space.
- The format `plain`: a number without a thousands separator, for years and codes. It is not abbreviated.

The conversion from 3 leaves `currency` and `unit` empty: nothing changes until someone chooses them.
Both travel with the same rule as the format (ADR 0166): a sum, an average,
a minimum, a maximum and its running total keep them. Everything is written with the single function (ADR 0164), so it holds
the same in tables, figures and charts.

The unit is text and not a list: the product does not know what each one measures. That is why it is not translated
or converted between units.

## What is not mixed

Two columns that say they are in different things (dollars and pesos, kilos and boxes) are not added,
subtracted or divided by each other. The rule is only one (`sameMagnitude`): an amount without a currency is of that
of the workspace, and a column that does not say what it is in contradicts none.

- The change against another measure says "Sin comparación".
- A target in another currency or unit is shown with its own and it is said why there is no progress; nor is it
  drawn on the same scale, or a range.
- In a series chart, those that do not go together are not stacked; an axis that joins them names no
  currency or unit, and each series says its own in the tooltip.
- 100% bars with different measures are not drawn: it is said why.

It does not look at what the person writes by hand in the options of a widget (a fixed target, a reference
line): it is understood in the unit of the value.

## What it does not do

It does not convert amounts between currencies: the currency says what the data is in, not what one wants to see it in.
It does not guess currency or unit from the column name.
