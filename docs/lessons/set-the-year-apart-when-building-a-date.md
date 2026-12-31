# Set the year apart when building a date from its parts

Date: 2026-12-31

**What happened.** A time axis drew the year 50 as 1950. A dataset refused `0050-01-01` as a date
that does not exist, and the arithmetic of the date picker did not read it either.

**Cause.** `Date.UTC(year, …)` and `new Date(year, …)` read a year from 0 to 99 as 1900 to 1999.
Other places of the product already set the year with `setUTCFullYear`; these three did not.

**Since then.** The three set the year apart, the chart library through its patch (ADR 0344). The
other uses of `Date.UTC` in the product were looked at: they take a fixed year or one that comes from
a spreadsheet date, which starts in 1899.

**Guarded by.** `packages/charts/src/time-years.test.ts`, `packages/core/src/datasets.test.ts` and
`packages/ui/src/calendar.test.tsx`.
