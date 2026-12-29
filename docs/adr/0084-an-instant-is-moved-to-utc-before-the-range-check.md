# 0084. An instant is moved to UTC before looking whether it fits in the range

Date: 2026-11-20. Status: accepted, reviewed (boundary F1-2; see "Changes from the review", at the end). Fix (level N2, boundary F1-2). It touches `packages/connectors/src/values.ts` (a sensitive route):
it carries a review of its own.

## Context

The contract of common values (ADR 0022 and 0066) says that a `datetime` with a zone is an
instant, which travels in UTC, and that what falls outside the years 0001 to 9999 arrives as `null`.
`toDatetime` looked at whether the **written** year fitted before moving the instant to UTC. But with another
`timezone` in the session Postgres writes the same instant with that place's time:
`9999-12-31 23:00:00+00` comes out as `10000-01-01 08:00:00+09`, and `0001-01-01 00:00:00+00` as a
year BC (`0001-12-31 19:17:14-04:42:46 BC` in Santiago). The converter delivered `null`, without
error, for an instant that does fit. It happened the same in the Postgres connector and in the store.

## Decision

- The year is looked at **after** moving the instant to UTC. With a zone, the written date is validated as
  a calendar (month, day, leap year) without a year limit, the offset is subtracted and only then
  `formatInstant` checks 0001 to 9999.
- Years BC with a zone are read as astronomical years (1 BC = year 0, 2 BC = year -1), the same
  as Postgres writes them, and are moved to UTC with the same arithmetic. The year `0000` without `BC` is that
  same year 0, written the ISO 8601 way (the review added it).
- Without a zone (clock time) there is nowhere to move anything: the written year has to fit, as before.
- A year `Date` cannot represent (more than 275,760) still gives `null`: no offset of
  less than a day brings it back. What is unreadable (a zone of more than 23 hours, text that does not match) still
  throws the internal error, never a silent `null`.
- The other two forms reviewed: `date` carries no zone or time, so there is no offset to look at
  (the written year is what counts); `time` does not accept a zone (`10:15:30+02` is an invalid value and
  fails). They do not have the gap.
- Fixing `TimeZone` in the sessions is not the solution: any query can change it
  (`set_config`), and other sources write with their zone.

## For the tasks that follow

- A connector that delivers instants as text with a zone can do so with any offset; the
  common converter moves them to UTC. A connector that delivers `Date` does not have the problem.
- If the contract adds another type with a zone (for example `timetz`), the range is always looked at on the
  value already moved to UTC, not on what was written.

## Changes from the review

A review of its own (2026-11-21), in another session and from scratch. One serious finding, fixed
with its test. The rest holds.

**The serious one: the year `0000` with a zone still arrived null**

- The fix moved to UTC the five-digit years and those Postgres writes with `BC`, but
  cut off beforehand any year written `0000` ("year 0 does not exist"). In ISO 8601 it does exist: it is
  1 BC, and it is how a source that does not use eras (an API, a
  file) writes the year before 0001. `0000-12-31T19:00:00-05:00` is the start of year 0001 seen five hours west of
  UTC, and arrived `null` without warning: the same gap with another way of writing the year.
- It was reproduced through the API connector without correcting any type: of three records with the same
  field (`2031-03-04T10:15:30Z`, `0000-12-31T19:00:00-05:00`, `0001-01-01T00:00:00Z`) the column
  comes out `datetime` and the second value arrives null, even though it is the same instant as the third.
- Now, with a zone and without `BC`, `0000` is the astronomical year 0 and is moved to UTC like the others.
  What falls in year 0000 already in UTC (`0000-12-31T23:59:59Z`), `0000` without a zone and
  `0000 … BC`, which does not exist, stay null. Postgres never writes `0000` and rejects it on reading it, so for
  Postgres and the store nothing changes.
  Since the review of ADR 0089 there is an exception: `0000` without a zone written with
  `24:00:00` or `23:59:60` on its last day arrives as `0001-01-01T00:00:00`, which is the time it
  names.
- Test in `values.test.ts` ("el año 0000 con zona es el 1 a. C. de ISO 8601…"): it fails with the
  PR's code and with main's.

**What the review measured and holds**

Except where said otherwise, each pass ran with the PR's code. The review's fix
only changes the class of year `0000`, as the comparison with main shows, which did run with it.

- **The PR's tests fail with main as it says:** 3 of the converter, 9 of the Postgres connector and 9
  of the store, with main's `values.ts` put in its place.
- **What already worked arrives the same.** Three million random texts (years from 0000 to six digits,
  valid and invalid dates and times, fractions, the five forms of the offset, with and without `BC`)
  through main's converter and the new one: they are identical, value or error, except in three classes, all
  with a zone: year of five digits or more, `BC`, and year `0000`. In those, the new one matches in all
  cases a separate calculation made with big integers, and everything it delivers has the common form.
- **Against a real Postgres (16.16), through the connector**, already with the review's fix: the server's 487
  zones and five more POSIX zones, with 115 instants (the two edges with microseconds,
  just outside each edge, the extremes of the type, `infinity` and a random sample). That is 56,580
  values, each compared with what the same server says that instant is in UTC; 1,754
  of those that fit came out written with five digits or with `BC`. None arrives shifted, rounded
  or null without cause.
- **Through the store**, the 487 zones with 24 instants: 11,688 values, 1,039 with five digits or
  `BC`, without failures. This pass ran with the PR's code, before the `0000` fix, which
  touches no form Postgres writes. The text a Postgres 17.12 writes for those same
  11,688 cases was passed through the converter, without failures (not through the store).
- **`DateStyle`.** With `ISO` in any order (`DMY`, `MDY`, `YMD`) the value arrives well. With
  `SQL`, `Postgres` and `German` the query fails with the converter's internal error, for
  `timestamptz`, `timestamp` and `date`: a different value never arrives.
- **`timetz`** arrives as text, just as the source writes it (it is not in the type table of the
  connector or the store): it does not go through the range. A `timestamptz` inside an array or a
  range is also text.
- **API and files**, run with the fix: both infer `datetime` only with four-digit
  years, so a `0000-…` with a zone now counts as `datetime` when inferring the type and arrives with
  its value. A five-digit year leaves the column as text, without losing the value; with the type
  corrected by hand, the instant arrives. **BigQuery**, read in the code and not run: it asks for its
  instants in microseconds and does not go through this path.

**Refinements to the text above**

- "What is unreadable still throws the internal error" holds for four-digit years. With a year of
  five digits, with `BC` or with `0000`, an unreadable offset gave `null` in main and now throws the
  error, as in the other years. It is a change, and it is the right one: an offset that cannot be
  read is a failure of whoever delivers, not a datum out of range.
- Postgres does write offsets of more than 23 hours: with a POSIX zone (`XXX+24`, `<+30>-30`, up to
  167:59) set by the query with `set_config`. The converter does not read them and the query fails with
  the internal error, for any instant; it already happened in main (at the edge, main gave `null`). No
  wrong value arrives. That is why it still holds that no readable offset brings back
  a year `Date` does not represent. "With any offset", in "For the tasks that follow", means
  up to 23:59:59. It remains as a minor one, for an issue.
