# What goes in a title is read as all of it

Date: 2027-01-02

**What happened.** The title of a curve of December said that a rate was 14.28 % against 6.17 %, eight points up. In the month it
was 15.99 % against 16.23 %: it had gone down. The 14.28 % was the 31st of December and the 6.17 % the 1st of January of the
other period, and beside it went «2 Dec 2025 – 1 Jan 2026», the dates of all of it. It was seen comparing the title with
the query.

**Cause.** What is not added up said its last value, with its date (ADR 0339). Over the curve, small, it was one more figure of
it. When the figure went up to the title (ADR 0424) nobody looked again at what it was of: the tests of that change
drew sums. And a day moved by weeks was called by the whole period, because only whole months knew which day went with each.

**Since then.** What a measure is in all the period is asked of its source (ADR 0426), in the line, the bars and both together.
A day that is moved by days or by weeks is called by its own date. When a figure changes place, it is tried with a sum, a
rate, a distinct count and a snapshot, and against the query.

**Guarded by.** `packages/widget-line-chart/src/component.test.tsx`, `packages/widget-bar-chart/src/component.test.tsx`,
`packages/widget-combo-chart/src/component.test.tsx`, `packages/widgets-kit/src/contrast-in.test.ts`,
`apps/web/src/server/title-wholes.test.ts` and `apps/web/e2e/title-of-a-rate.spec.ts`, which works out the
rate on its own and looks for it in the title.
