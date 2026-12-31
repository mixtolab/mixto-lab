# 0324 · A goal in another unit is not compared; missing is not empty

- Date: 2026-12-30
- Status: accepted

## Context

The findings widget took 100 US dollars against a goal of 90 euros and said a gap of 10, written in
dollars. `sameMagnitude` (ADR 0223) already knew the two could not be subtracted, but the code that
counts goals (`widgets-kit/goal`) never asked it.

The same widget, and the table's filter, groups and sparklines, made their keys with
`String(value ?? "")`: a member without a value and one with an empty text became one. Two members
of 30 and 10 against goals of 20 showed a gap of zero and nobody short.

## Decision

**A value and its goal are checked twice.** A slot declares which slot it is the goal of
(`SlotDeclaration.goalOf`), by position or, in the table, as the option of a progress column
chooses. Publishing a page refuses a pair in different currencies or units
(`goal_other_magnitude`). The widget asks again before calculating, because a page published
earlier keeps opening and a dataset can change afterwards: there is no figure, and the widget says
why. No rate is assumed and nothing is converted. `goalOf` is not part of the frozen copy of a
widget version: the documents it admits are the same.

A model widget is checked on publishing with what the model says of each measure (a fixed or
workspace currency, a unit, or the currency the question asks for). A currency read from a column
is only known on calculating.

**Proportions are not added up.** The findings sentence adds gaps over moments and over members.
Three stores at 85 %, 80 % and 90 % of a 95 % target were said to be "15% short" as a pair, a
figure of nothing. A percentage, a division, an average, a distinct count, a lowest or a highest is
not added: the sentence says so, and the list, which adds nothing, still says each one.

**Keys carry the type.** `partKey` (already used by the heatmap, the scatter and the percent bars)
is the key of a member, a choice, a group and a sparkline. An empty text reads "(empty text)", apart
from a missing value.

## Not covered

- A balance over several dates is not added either, but a dataset column cannot say it is a balance,
  and a running total does not say it is one. Both need a declaration.
- A model measure without its own format does not carry the currency of its column to the result,
  so there is nothing to compare. This was read in the code, not reproduced.
- A percentage against an amount still passes: `magnitudeOf` speaks of currencies and units only.
- The home page leaves out the progress of an incomparable goal without saying why.
