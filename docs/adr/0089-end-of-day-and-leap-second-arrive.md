# 0089. End of day and leap seconds arrive, and the store's edge does not come back as null

Phase and task: F1

Date: 2026-11-21. Status: accepted, reviewed (boundary F1-2; see "Changes from the review" and "Team decisions
after the review", at the end). Another pending item
(level N2, boundary F1-2). It changes the connector contract (ADR 0066, point 10) by
team decision of 21-Nov-2026. It touches `packages/connectors/src/values.ts` (a sensitive route): it carries a review of
its own.

## Context

The review found values that the source delivers correctly and that the common converter discarded
without warning:

- `time '24:00:00'` (the end of the day) and `timestamp`/`timestamptz` written with `24:00:00`.
- The leap second, `23:59:60`.
- In the store, an instant that the database rounds to the year 10000, which the common type does not have.

## Decision

**Like Postgres** (the team, 21-Nov-2026). It was checked against Postgres 16.16 and 17: in `time`,
`24:00:00` is valid; `23:59:60` becomes `24:00:00` and `12:00:60` becomes `12:01:00`; in `timestamp` and
`timestamptz`, `24:00:00` is the start of the following day and second 60 rolls over to the next minute,
keeping its fraction (`12:00:60.5` becomes `12:01:00.5`); `24:00:00.5` and `23:59:60.5` are errors,
because the written time cannot go past `24:00:00`. `timetz` is not in the contract and arrives as text.

1. `toCommonValue("time", …)` accepts `24:00:00` and rolls second 60 over to the next minute.
2. `toCommonValue("datetime", …)`, with or without a zone, rolls `24:00:00` and second 60 over to the
   following day or minute. This is done with `Date`, which already knows how to carry into the next
   day, month and year. Without a zone, the year is checked after that carry: if it lands in year 10000,
   it arrives as null (it does not fit).
3. The written time does not go past `24:00:00` (like Postgres): second 60 may carry a fraction except
   in `23:59:60`, and `24:00:00` carries none. A time Postgres rejects is an error, not a null (see
   "Team decisions after the review"). Years outside 0001 to 9999 still arrive as null.
4. `isCommonValue("time", "24:00:00")` is true. A `datetime` never carries `24` or `60`.
5. **The store.** A `time` rounded to the edge now comes back as `24:00:00` (previously null). A
   `datetime` that from `9999-12-31T23:59:59.9999995` would be rounded to the year 10000 is **rejected
   on loading** (`storageText`, a configuration error, without the value), because a read could not
   return it. It is rejected rather than truncated: the store rounds the seventh digit across the whole
   range, and truncating only at that edge would treat it two different ways.

Sorting, filtering and comparing a `time` with `24:00:00` works because it is the largest value and its
text sorts the same way as its value; the store saves it as `time without time zone`, which accepts it.

## What is assumed, and what happens if it fails

- **That the database rounds to microseconds with 7 digits or more.** If another version rounded
  differently, the edge rejection would still give a visible error (not a null) for whatever crosses it,
  and anything not rejected would come back as a value, or as null because the year is out of range: the
  store's load-and-read test would reveal it, since it runs against each version's database.
- **That a source accepts `24:00:00` as a `time` parameter.** If not (another warehouse), the source
  fails with its own error and the value is not altered.

## What changes for what is already saved

Nothing. A saved document with a `time` or a `datetime` already conformed to the single form; this
decision only **adds** a valid form (`24:00:00` in `time`). It changes no schema and there is no
conversion.

## For the tasks that follow

- A new connector does not normalize these values by hand: it passes them through `createRowEncoder`.
- Anything that renders or formats a `time` must accept `24:00:00` (today nothing in the app interprets
  it).
- If a source has a `time` without `24:00:00` (for example, a warehouse parameter), the conformance
  suite could ask for an edge case; it remains a proposal.
- The start of the year 10000 does not fit in the common type: if the team wanted to widen the range,
  that would be another contract decision.

## Changes from the review

A review of its own (2026-11-21), in another session and from scratch, against Postgres 16.16 and
17.12. One serious finding, fixed with its tests. The rest holds.

**The serious one: second 60 with a fraction arrived null, and Postgres accepts it**

- The fix required `24:00:00` and second 60 to come without a fraction, and point 10 of ADR 0066 gave
  that as Postgres's rule. It is not. Postgres requires that the written time not go past `24:00:00`: it
  rejects `24:00:00.5` and `23:59:60.5`, but accepts `12:00:60.5` (it becomes `12:01:00.5`) in `time`,
  `timestamp` and `timestamptz`.
- What was lost: a leap second with a fraction written in a place's local time. The one of 31-Dec-2016
  in Tokyo is `2017-01-01T08:59:60.5+09:00`; Postgres reads it as `2017-01-01 00:00:00.5+00`, and the
  converter delivered `null`. Through the API connector, in a column with other dates, it silently
  arrived as null. In a file it was a visible error, and it does not happen through the Postgres
  connector, because the database already delivers it normalized.
- The fix (`isWrittenClockTime`): second 60 rolls over to the next minute with its fraction, except in
  `23:59:60`, where the fraction would take it past the end of the day.
- Along the way, the same path without a zone checked the year before carrying to the next day:
  `0001-12-31 24:00:00 BC` (which Postgres reads as `0001-01-01 00:00:00`) and `0000-12-31T24:00:00`
  arrived as null. Now the year is checked afterwards. The `BC` form matches Postgres. The `0000` form
  does not: Postgres rejects that year with any time, and the converter reads it as ISO 8601, the same
  as it already did with a zone (ADR 0084, which said that `0000` without a zone stayed null: now it
  arrives when the end of day carries it into year 0001).
- Tests that fail without the fix: two in `values.test.ts` (a third pins down what still arrives as
  null), one in the API connector (`records.test.ts`), one in files (`cells.test.ts`) and two against
  the database in `postgres.fin-del-dia.test.ts`. One of these asks the database about 400 times written
  in five forms (`time`, `timestamp` and `timestamptz`, and the last day of the calendar) and requires
  the converter to deliver what the database accepts and null for what it rejects.

**What was checked and holds**

- The 10 tests of the fix fail with main's `values.ts` and `postgres-values.ts` (4, 2, 1
  and 3), as the PR says.
- Against Postgres 16.16 and 17.12, 48,495 texts of `time`, `timetz`, `timestamp` and `timestamptz`:
  the two versions give the same in all, and the converter accepts nothing the database rejects. That
  sample brings no year `0000`, which is the only form the converter accepts and Postgres does not.
  `date` does not change: the common type only reads `AAAA-MM-DD`.
- What already worked arrives unchanged: three million random texts through main's converter and the new
  one, identical except where main gave null because of hour 24 or second 60. Everything that comes out
  has the common form.
- The store: 7,500 values with seven to nine fraction digits, loaded and read. None comes back null or
  shifted by more than half a microsecond, and only what crosses into year 10000 is rejected.
- There is no saved document to convert: only a new valid form of `time` is added.

**What remained open** (the team resolved it the same day: see the next section)

- For the team: `2016-12-31T23:59:60.5Z`, a true leap second in UTC, with a fraction, arrived as null
  because Postgres rejects it.
- Years outside 0001 to 9999 arrive null without warning (`9999-12-31 24:00:00` without a zone, and what
  a query computes in the store): that has been the contract's rule since ADR 0022, not something
  introduced by this fix.
- The minor ones are in the report of the review PR.

## Team decisions after the review (2026-11-21)

**1. A time Postgres rejects is a visible error, as in Postgres. It never silently arrives as null.**
This applies to `2016-12-31T23:59:60.5Z` and to every written time Postgres rejects.

- The whole rule, measured against Postgres 16.16 and 17.12: anything past `24:00:00` is an error
  (`24:00:00.5`, `23:59:60.5`, `24:00:60`, `24:01:00`) and so is anything that is not a time (hour 25,
  minute 60, second 61), in `time` and in `datetime`, with or without a zone. Previously all of that
  arrived as null; `10:61:00` and `25:00:00`, since ADR 0022.
- `toCommonValue` throws the usual internal error (`invalid_common_value`, without the value).
  Deliberately no new error was created: the API connector and the files connector already turn it into
  a configuration error naming the column, and a different error would have surfaced through the API
  without saying which column.
- The time is checked before the date and the year, because Postgres rejects these too (measured on
  16.16): `2031-02-30T25:00:00`, `10000-01-01T25:00:00` and `0044-03-15 25:00:00 BC` are an error.
- Through the API connector: a column with other dates and a nonexistent time no longer delivers a null;
  the read fails with "A column cannot be read as its type" and the column's name. Alone in its column,
  it leaves the column as text, without error. Through files it was already an error. It does not happen
  through the Postgres connector or the store: the database never writes such a time.
- The 30,525 texts that Postgres 16 and 17 rejected in the review's measurement (555 of `time`, 4,995 of
  `timestamp` and 24,975 of `timestamptz`) give an error. The 12,870 it accepts, which the converter
  already delivered, arrive unchanged. Three million random texts against the previous converter: the
  only difference is "null before, error now", and only with a nonexistent time.
- Tests that fail without the change: three in `values.test.ts` (the two lists of values that do not
  match the type and the one for the rule), one in the API connector and the database parity test, which
  now requires an error for what the database rejects. The times that moved from the "arrives null" list
  to the "is an error" list are not loosened tests: that is what the decision changes.
- **A difference from Postgres that remains, and is now visible.** A fraction of up to half a
  microsecond past the end of day (`24:00:00.0000001`, `23:59:60.0000004`): Postgres rounds it and
  delivers `24:00:00`; the converter does not round and returns the error (previously null). 330 of the
  texts measured. It is the builder's proposal, not a team decision.
- **What this decision does not touch.** Dates that do not exist (`2031-02-30`, `0000-00-00`): Postgres
  rejects them too, and through the API connector they still arrive as null among other dates, by the
  decision recorded in ADR 0036, with its tests. The same goes for year `0000` with a well-formed time
  (`0000-06-15T10:00:00`, `0000-01-01 10:00:00 BC`): Postgres rejects it and here it arrives as null, as
  an out-of-range year. The team's decision was about the written time; if it wants the same for dates,
  that is another change.

**2. Years outside 0001 to 9999 stay as ADR 0022 says: they arrive null.** Decided by the team:
it is not touched. It holds for `9999-12-31 24:00:00` without a zone, which is the year 10000, and for what a
query computes in the store and falls outside the range.
