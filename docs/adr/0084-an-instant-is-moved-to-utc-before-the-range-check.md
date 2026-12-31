# 0084. An instant is converted to UTC before checking whether it fits the range

Phase and task: F1

Date: 2026-11-20. Status: accepted, reviewed (boundary F1-2; see "Changes from the review", at the end). Fix (level N2, boundary F1-2). It touches `packages/connectors/src/values.ts` (a sensitive route):
it carries a review of its own.

## Context

The common values contract (ADR 0022 and 0066) says that a `datetime` with a zone is an instant, which
travels in UTC, and that what falls outside the years 0001 to 9999 arrives as `null`. `toDatetime`
checked whether the **written** year fit before converting the instant to UTC. But with another
`timezone` in the session, Postgres writes the same instant in that place's local time:
`9999-12-31 23:00:00+00` comes out as `10000-01-01 08:00:00+09`, and `0001-01-01 00:00:00+00` as a year
BC (`0001-12-31 19:17:14-04:42:46 BC` in Santiago). The converter delivered `null`, without error, for
an instant that does fit. It happened the same way in the Postgres connector and in the store.

## Decision

- The year is checked **after** converting the instant to UTC. With a zone, the written date is
  validated as a calendar date (month, day, leap year) with no year limit, the offset is subtracted, and
  only then does `formatInstant` check 0001 to 9999.
- Years BC with a zone are read as astronomical years (1 BC = year 0, 2 BC = year -1), matching how
  Postgres writes them, and are converted to UTC with the same arithmetic. The year `0000` without `BC`
  is that same year 0, written in ISO 8601 style (added by the review).
- Without a zone (wall-clock time) there is nothing to convert: the written year has to fit, as before.
- A year `Date` cannot represent (above 275,760) still gives `null`: no offset of less than a day brings
  it back into range. Unreadable input (a zone of more than 23 hours, text that does not match) still
  throws the internal error, never a silent `null`.
- The other two types reviewed: `date` carries no zone or time, so there is no offset to consider (the
  written year is what counts); `time` does not accept a zone (`10:15:30+02` is an invalid value and
  fails). Neither has the gap.
- Pinning `TimeZone` in the sessions is not the solution: any query can change it (`set_config`), and
  other sources write in their own zone.

## For the tasks that follow

- A connector that delivers instants as text with a zone can do so with any offset; the common converter
  converts them to UTC. A connector that delivers `Date` does not have the problem.
- If the contract adds another type with a zone (for example `timetz`), the range is always checked on
  the value already converted to UTC, not on what was written.

## Changes from the review

A review of its own (2026-11-21), in another session and from scratch. One serious finding, fixed
with its test. The rest holds.

**The serious one: the year `0000` with a zone still arrived as null**

- The fix converted five-digit years and those Postgres writes with `BC`, but rejected any year written
  `0000` up front ("year 0 does not exist"). In ISO 8601 it does exist: it is 1 BC, and it is how a
  source without eras (an API, a file) writes the year before 0001. `0000-12-31T19:00:00-05:00` is the
  start of year 0001 seen five hours west of UTC, and arrived as `null` without warning: the same gap
  with another way of writing the year.
- It was reproduced through the API connector without overriding any type: of three records with the
  same field (`2031-03-04T10:15:30Z`, `0000-12-31T19:00:00-05:00`, `0001-01-01T00:00:00Z`) the column
  comes out `datetime` and the second value arrives as null, even though it is the same instant as the
  third.
- Now, with a zone and without `BC`, `0000` is astronomical year 0 and is converted to UTC like the
  others. Whatever still falls in year 0000 once in UTC (`0000-12-31T23:59:59Z`), `0000` without a zone
  and `0000 … BC`, which does not exist, stay null. Postgres never writes `0000` and rejects it as
  input, so nothing changes for Postgres and the store. Since the review of ADR 0089 there is an
  exception: `0000` without a zone written with `24:00:00` or `23:59:60` on its last day arrives as
  `0001-01-01T00:00:00`, which is the time it denotes.
- Test in `values.test.ts` ("el año 0000 con zona es el 1 a. C. de ISO 8601…"): it fails with the
  PR's code and with main's.

**What the review measured and holds**

Except where said otherwise, each pass ran with the PR's code. The review's fix only changes the
year-`0000` class, as the comparison with main shows; that did run with it.

- **The PR's tests fail with main, as it says:** 3 of the converter, 9 of the Postgres connector and 9
  of the store, with main's `values.ts` swapped in.
- **What already worked arrives unchanged.** Three million random texts (years from 0000 to six digits,
  valid and invalid dates and times, fractions, the five forms of the offset, with and without `BC`)
  through main's converter and the new one: they are identical, value or error, except in three classes,
  all with a zone: year of five digits or more, `BC`, and year `0000`. In those, the new one matches an
  independent big-integer calculation in every case, and everything it delivers has the common form.
- **Against a real Postgres (16.16), through the connector**, already with the review's fix: the
  server's 487 zones and five more POSIX zones, with 115 instants (the two edges with microseconds, just
  outside each edge, the type's extremes, `infinity` and a random sample). That is 56,580 values, each
  compared with what the same server says that instant is in UTC; 1,754 of those that fit came out
  written with five digits or with `BC`. None arrives shifted, rounded or spuriously null.
- **Through the store**, the 487 zones with 24 instants: 11,688 values, 1,039 with five digits or `BC`,
  without failures. This pass ran with the PR's code, before the `0000` fix, which touches no form
  Postgres writes. The text a Postgres 17.12 writes for those same 11,688 cases was passed through the
  converter, without failures (not through the store).
- **`DateStyle`.** With `ISO` in any order (`DMY`, `MDY`, `YMD`) the value arrives correctly. With
  `SQL`, `Postgres` and `German` the query fails with the converter's internal error, for `timestamptz`,
  `timestamp` and `date`: a wrong value never arrives.
- **`timetz`** arrives as text, just as the source writes it (it is not in the type table of the
  connector or the store): it does not go through the range check. A `timestamptz` inside an array or a
  range is also text.
- **API and files**, run with the fix: both infer `datetime` only with four-digit years, so a `0000-…`
  with a zone now counts as `datetime` during type inference and arrives with its value. A five-digit
  year leaves the column as text, without losing the value; with the type set by hand, the instant
  arrives. **BigQuery**, checked by reading the code, not run: it requests its instants in microseconds
  and does not go through this path.

**Refinements to the text above**

- "Unreadable input still throws the internal error" holds for four-digit years. With a year of five
  digits, with `BC` or with `0000`, an unreadable offset gave `null` in main and now throws the error,
  as in the other years. It is a change, and it is the right one: an unreadable offset is a failure of
  whoever delivers it, not an out-of-range value.
- Postgres does write offsets of more than 23 hours: with a POSIX zone (`XXX+24`, `<+30>-30`, up to
  167:59) set by the query with `set_config`. The converter does not read them and the query fails with
  the internal error, for any instant; it already happened in main (at the edge, main gave `null`). No
  wrong value arrives. So it still holds that no readable offset brings back a year `Date` cannot
  represent. "Any offset", in "For the tasks that follow", means up to 23:59:59. It remains as a minor
  one, for an issue.
