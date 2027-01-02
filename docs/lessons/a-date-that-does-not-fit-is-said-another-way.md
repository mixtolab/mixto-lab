# A date that does not fit is said another way

Date: 2027-01-02

**What happened.** Beside a line, the other period was called «2 Dec 2025 to 1…». Half a range of dates is not a shorter
name: it says neither of its two days.

**Cause.** What is drawn beside a line has a width it may not pass, and a longer text is cut with an ellipsis. That was
looked at with the names of months, which fit. The dates of 52 weeks before are not those of a whole month.

**Since then.** The name of a period comes with a brief one, «52 weeks before», and who draws it takes the first that fits.
The dates stay in the notice and when pointing at the line.

**Guarded by.** `packages/widget-line-chart/src/figures.test.ts` («dates that do not fit are not cut…») and
`packages/widgets-kit/src/compared-name.test.ts` («some time before is called so…»), that fail with the old mistake.
