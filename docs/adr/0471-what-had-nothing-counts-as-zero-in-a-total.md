# 0471. What had nothing counts as zero in a total

Date: 2027-01-02. Status: accepted. It changes how a total is compared in a widget that adds up its rows
([ADR 0339](0339-a-line-says-its-figures-over-its-points.md)).

## Context

Of the total of a line, of some bars or of a ranking, only the rows with a figure on both sides were compared. It was so that
half a month was not looked at against a whole one. But a day without sales because it was closed was left out too, with what
had been sold on it the year before, and so was a brand that did not exist then.

So one page said two things of the same sales. A row of figures, which asks the source for the total, said -3.5 %; the line
under it, -7.8 %. The line said in small letters which two figures it had subtracted, and neither was the total.

Since then the source stops the other period where this one goes ([ADR 0312](0312-a-comparison-is-calculated-like-the-figure.md),
[ADR 0470](0470-the-same-point-is-the-last-day-with-data.md)). What the rule was for is solved before the rows arrive.

## Decision

- **With both periods over, or cut at the same point, all of one is compared with all of the other.** A row without a
  figure on one side counts as zero there, when the measure adds up. The highest and the lowest are those of all the rows.
- **A side without a figure in any row is not zero.** A brand that is new, or a store without a sale in the whole period, has
  nothing to be compared with, as the source says of it.
- **The same under each column of a line, and in a bar that gathers several days**, so that what the columns differ by adds up
  to what the total does. A day it was closed says all it fell.
- **The comparison says whether it is `complete`**: whether all that the other period had is in some row. It is not when days
  have no pair (29 to 31 January, day by day, against February) or when a dataset had groups that are only in the other period.
- **Without that, the earlier rule stays:** only the rows that have both, and it is said which two figures the change is of. It
  is said too when what is missing is in no row, which was kept quiet.
- **Against another measure nothing changes.** A store without a goal is not a store with a goal of zero.

## Options that were left out

- Asking the source for the total of every widget. It is one more question for each, and the rows already bring it.
- Having the row of figures count only the days that both have. A store that closes on a holiday did sell less.

## Consequences

- A page may say another change than the one it said, on the widgets that left rows out. It is the one its figures gave.
- A widget over a dataset with groups or days that are only in the other period still compares those that have both. Its
  engine knows them and does not send them: sending them would add rows to tables that are already published.
- When a dataset is cut by week or month, or its source adds up each period, it is not known whether something was left out.
