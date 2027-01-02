# 0477. The sign of an amount goes before its currency

Date: 2027-01-02. Status: accepted. Changes: ADR 0164, in how an amount below zero is written.

## Context

The same amount was written in two ways on one page: «$-175» whole and «-$5,8 M» short, and also «$+7.500» and «+$576,5 k». It is what
`Intl.NumberFormat` gives: nine regions (Chile, Venezuela, Ecuador and Paraguay, the Netherlands and Belgium, and Switzerland in three
languages) put the currency first in the whole form and the sign first in the short one. In the other regions looked at, the sign goes first in
both.

## Options

1. **Leave what the region says.** It is the written custom of some of them, but the page is not even with itself.
2. **Write the short one like the whole one.** It is even, and the sign is hidden in the middle of the figure.
3. **The sign first, in both.**

## Decision

Option 3. Whether an amount is below zero is the first thing that is read in it, and in a column of figures the signs line up.

- It is asked of the language and not of a list of countries: if the currency goes before the sign, they are swapped. What goes between the currency
  and the figure is what that language writes when there is no sign («-CHF 175»).
- Where it already goes first nothing is done, not even looking at each text. Where it does not, the beginning of the text is compared, which costs the same
  for any figure.
- It is done in the only place that writes figures, so pages, tables, axes, what is read aloud and what an agent receives say the same.

## What is missing

Whoever builds a page cannot choose another way, such as parentheses for a loss.
