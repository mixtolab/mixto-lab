# 0187. A single reader of a zone's time, in core

Phase and task: Fix

Date: 2026-11-27. Status: accepted, reviewed. Fix. It touches a sensitive path:
`packages/query/src/` (`dates.ts`, `cache-expiry.ts`, `compare-times.ts`); it does not change SQL or what
reaches a source.

## Context

Reading what time a zone's clock shows, or how far ahead it is, was written five times, each
with its own `Intl.DateTimeFormat`: the reader of `core` that another change created (`zone-clock.ts`, ADR 0169) and
four copies, each with its exception in `scripts/check-format.mjs`: `calendarDayIn` in
`query/dates.ts`, `wallClockAt` and `offsetAt` in `query/cache-expiry.ts`, `localDay` in
`platform/jobs/query-run-prune.ts` and `offsetFrom` in `query/compare-times.ts`. A sixth reading, the
validation of the zone in `apps/web/src/lib/workspace-settings.ts`, built another `DateTimeFormat` with
`timeZone`. They did not behave the same at the edges of the calendar.

## Decision

**1. All of them read with `zoneClock`.** The four copies and the validation move to `@mixto/core`. What a
copy did and the reader did not was added to the reader:

- `instantsAt(wall)`: the instants at which the clock shows a clock time, from earliest to latest. Two if
  the time repeats; if it does not exist, the first instant that already passed it. It is what
  `instantsAtLocalTime` of the cache computed, and `startOfDay` is now its first instant at midnight.
- `dateAt(instant)`: the `AAAA-MM-DD` date of an instant in the zone. `calendarDayIn` and
  `localDay` use it. `platform` still does not depend on `query`.
- `isKnownTimeZone(zona)`: whether the reader can be built with that zone. `isTimeZone` of the
  settings uses it, so the zone that is saved is the one read afterwards.
- **The form for series** (`zoneClock(zona, { series: true })`): the offset is asked at the two
  edges of each UTC hour and, if it is the same, it holds for the whole hour. It was what
  `compare-times.ts` did (ADR 0162) and it uses it there. It remembers each edge while the reader lives, without
  forgetting any: what it takes up grows with what is read, and one is built per series (see "Changes from the
  review"). Without the option, each reading is a single question to `Intl`, which is what is cheap for
  loose instants (`shape-cost.test.ts` counts those questions).

**2. The stricter behavior stays,** that of `zoneClock`. A zone that does not exist is an `AppError`
with `invalid_timezone`; an instant, a time or a day outside the years 0001 to 9999 in the zone, or an
instant `Date` cannot count, one with `date_out_of_range`. What is around an instant (a
day before, the next hour) is looked at without that cap, so the edges of the calendar are read. What
changed, each with its test red with main's code:

| Copy                  | Case                                | Before                                              | Now                        |
| --------------------- | ----------------------------------- | --------------------------------------------------- | -------------------------- |
| `calendarDayIn`       | `new Date(NaN)`                     | `RangeError` from `Intl`                            | `date_out_of_range`        |
| `instantsAtLocalTime` | `"+05:30"`, `0050-06-15` at 10:00   | `Date.UTC` read it as 1950                          | `0050-06-15T04:30:00.000Z` |
| `instantsAtLocalTime` | `"+05:30"`, `0001-01-01` at 00:00   | did not look at the era                             | `0000-12-31T18:30:00.000Z` |
| `timeReader`          | `UTC`, `0001-01-01T00:00:00Z`       | `date_out_of_range` (it asked about the day before) | the point, `dayStart`      |
| `localDay`            | an instant of 1 BC and one of 10000 | `"0001-12-31"`, `"10000-01-01"`                     | `date_out_of_range`        |
| `localDay`            | a zone that does not exist          | `RangeError`                                        | `invalid_timezone`         |

For the cleanup nothing visible changes: the time is that of the database, and whoever calls caught any
error and skipped the workspace. The others coincide in everything from 0001 to 9999 away from the edges (the
review measured it in 22 zones).

**3. `compare-times.ts`** takes from the reader the second pass of a repeated hour (`instantsAt`: there is an
earlier instant with the same time) and the start of the day (`startOfDay`, one per consecutive day). The
text of the date and the time it still builds itself. _(It changed in the second round: it reads each point with
`point`, which also writes the date and the time. See "Second round of the review".)_

**4. Without exceptions.** The four of the copies and that of
`workspace-settings.ts`, which no longer uses `Intl.DateTimeFormat`, are deleted from `check-format.mjs`.

**5. The rule** (`scripts/check-zone-reader.mjs`, runs in `check-zone-reader.test.mjs` with
`pnpm test`): in the product code, outside `zone-clock.ts` and `format.ts`, any
`DateTimeFormat` that is not `Intl.DateTimeFormat().resolvedOptions()` with nothing between the parentheses
(it reads the device zone; `i18n/request.ts` and the workspace form use it) gives red, and any
`Temporal`. _(It changed in the second round: it does not let that form through either; the device zone is
`deviceTimeZone`, of the reader.)_ It has no exceptions. It is stricter than "a `DateTimeFormat` with `timeZone`" because
the options can arrive in a variable. **Proposal:** the issue did not ask for `Temporal`; Node 24
does not bring it, but when it does it also reads zones.

## How it is checked

- `packages/core/src/zone-clock.test.ts`: the repeated hour and the one that does not exist in `Europe/Madrid` and in
  `America/Santiago`, the skipped day of Apia, the edges of the calendar, `dateAt`,
  `isKnownTimeZone`; the form for series reads the same as the loose one in seven zones (a whole year,
  every 53 minutes, and each start of day), asks less than once every 20 instants in a series
  of one minute, and does not ask again what it already read in a shuffled series of 22,000 hours (with the
  cap of 10,000 of the first version, that test gives red).
- The tests of each copy: `dates.test.ts`, `cache-expiry.test.ts` (it adds the repeated hour and the
  midnight that does not exist in Santiago), `compare-times.test.ts` and `query-run-prune.test.ts`. Those of
  the table above give red with main's four copies.
- `scripts/check-zone-reader.test.mjs`: the repo passes, and with main's copy of `dates.ts` back
  it gives red (`git show origin/main:packages/query/src/dates.ts > packages/query/src/dates.ts && node
  scripts/check-zone-reader.mjs`: two lines, exit 1).
- Cost of the comparison, with the harness of ADR 0162 (`pnpm exec tsx
  packages/query/src/measure/compare-measure.ts America/Santiago`, 100,000 rows, median of 5, in the
  turn, load 7 to 13): "one different instant per row" gives 851 ms with main and 780 ms with the branch;
  the other three cases, the same (27/28, 388/377 and 79/81 ms).

## What is assumed, and what happens if it fails

No data is lost or changed: the reader only answers, and what a task saves (the day of the
cleanup, when the cache expires) stays the same as before in the years 0001 to 9999 away from the edges.

- That a zone does not change offset twice between two consecutive days (ADR 0169). If it did, one
  of those times or a start of day could come out shifted.
- The form for series assumes besides that it does not change twice within one UTC hour (ADR 0162). It is
  weaker than the previous one. If it did, an instant of that hour would be read with the offset of its
  edges.

## For the tasks that follow

- **Task 14 (series):** whoever reads many nearby instants uses `zoneClock(zona, { series: true })`,
  one per series, and releases it with it: it remembers everything it reads while it lives. For a few
  loose ones, without the option. The date of an instant is `dateAt`; with the time, the pass and the start
  of the day, `point`, which is what is cheap for a series: `instantsAt` and `startOfDay` search from the clock
  time and look at hours the series does not touch.
- `timeTicks` of the chart layer builds a loose reader each time the library asks for the ticks
  (ADR 0169). It could use the form for series; it was not measured whether it is needed.
- The rule reads text, like `check-format`: it does not see `Intl` kept in another variable
  (`const I = Intl`). `check-format` already marks that (a loose `Intl` is a use without exception).

## Changes from the review

Reviewed by: Opus, high effort (27-Nov-2026).

**The cap of 10,000 edges of the form for series was removed (serious, of maintenance).** It was a
fixed number without a written reason and, on going over it, the reader forgot the oldest edge and asked for it
again. That is only cheap if the series is read in order and touches fewer than 10,000 hours. A
period comparison reads the rows in the order the query delivers them, which may not be
sorted, and the factory row cap (100,000) lets series of years through. Measured in the turn,
`timeReader` in `America/Santiago`, 100,000 instants, median of 3, against main and against the branch
without the cap:

| Series                                     | Main     | With the cap | Without the cap |
| ------------------------------------------ | -------- | ------------ | --------------- |
| One per minute, in order                   | 157 ms   | 131 ms       | 127 ms          |
| One per minute, shuffled                   | 193 ms   | 213 ms       | 193 ms          |
| One per hour, 11 years, in order           | 629 ms   | 1,324 ms     | 529 ms          |
| One per hour, 11 years, from last to first | 634 ms   | 1,312 ms     | 534 ms          |
| One per hour, 11 years, shuffled           | 718 ms   | 23,671 ms    | 628 ms          |
| One per day, 274 years, shuffled           | 1,684 ms | 30,246 ms    | 3,477 ms        |

The comparison runs in the web server process, all at once: with the cap, those 24 s
blocked the whole process. Without the cap, the memory the reader takes up on finishing was 4 MB in
the hourly series and 29 MB in that of 274 years (main: 5 and 20 MB). It grows with what is read, like the series
itself, which is already in memory, and is released with the reader, one of which is built per comparison. It is what
`compare-times.ts` did in main (ADR 0162).

The new test of `zone-clock.test.ts`, «recuerda lo que leyó mientras vive…», reads 22,000 hours of
Santiago shuffled with a fixed seed, as `compare-times.ts` does, and counts the questions to
`Intl`. With the cap it gave red: 189,625 questions, with a limit of 44,000. The test
«recuerda a lo más 10.000 bordes…», which fixed precisely the forgetting, was deleted.

The harness of ADR 0162 reproduces: "one different instant per row", 823 ms with main and 754 ms with
the branch. It only measures a series per minute in order (some 1,700 hours), which never reached the cap.

**The rest was checked and stays the same.** I compared main's copies with the branch in 22 zones (Santiago,
Madrid, New York, Lord Howe, Chatham, Kathmandu, Havana, Asunción, Beirut, Cairo, Troll, St.
John's, Apia, São Paulo, Tehran, Kiritimati, Scoresbysund, Dublin, Casablanca, `UTC`, `Etc/GMT+3`
and `+05:30`), around each time change of 1994, 2011, 2016, 2018, 2025, 2026 and 2031:

- `timeReader`: 237,944 points every 10 minutes, in order and shuffled. The only differences are the
  44 of the first day of the calendar of the table above.
- `instantsAtLocalTime` and `cacheExpiresAt` (`daily_at` every 30 minutes): 771,264 cases, without
  differences.
- `localDay` against `calendarDayIn`: 593,486 minutes, without differences.

## Second round of the review

Built by: Opus, high effort (27-Nov-2026). Four points of the orchestrator.

**1. The comparison is no longer slower than main.** With the review, a shuffled series of 100,000 days
took twice as long as main. The cause: `timeReader` asked, for each point, `instantsAt` (five
looks at a day or two from the instant and its candidates) and `startOfDay` (as many around
midnight, once per consecutive day). In a series by day shuffled, those looks fall in hours that
the series does not touch, so almost all were new questions to `Intl`, and the last remembered day never
served. Now the reader has `point(instante)`, which makes main's looks: a day before (if the
clock was further ahead, it went back in between, and it is the second pass if the instant of that
setback showed the same time) and a millisecond before (the day starts if that one already belonged to the previous day). The
two looks almost always fall in hours the series already asked about. A new test compares `point` with
`instantsAt` and `startOfDay` in six zones every 15 minutes of a year: the rule lives on both sides.
Removing each guard of `point` gives red (7 and 4 failures).

Measured with a new harness, which repeats the cases of the review (`pnpm exec tsx
packages/query/src/measure/time-reader-measure.ts America/Santiago`: 100,000 instants, median of
3, shuffled with a fixed seed). The three columns, one after another in the same turn, with
`compare-times.ts` of main, of the branch after the review (`0941f227`) and of now. The machine was
loaded (`uptime`: 17.58 20.42 17.34): the proportions hold.

| Series                           | Main     | After the review | Now      |
| -------------------------------- | -------- | ---------------- | -------- |
| One per minute, in order         | 156 ms   | 130 ms           | 113 ms   |
| One per minute, shuffled         | 180 ms   | 194 ms           | 147 ms   |
| One per hour, in order           | 641 ms   | 572 ms           | 550 ms   |
| One per hour, from last to first | 634 ms   | 567 ms           | 547 ms   |
| One per hour, shuffled           | 711 ms   | 669 ms           | 556 ms   |
| One per day, shuffled            | 1,706 ms | 3,070 ms         | 1,457 ms |

The harness of ADR 0162 (`pnpm exec tsx packages/query/src/measure/compare-measure.ts
America/Santiago`, column "Comparar", median of 5, main and now in the same turn, load 11 to
18): 28/28, 389/388, 81/81 and, in "one different instant per row", 847 ms with main and 772 ms now.

**2. The device zone also goes through the reader.** The note of ADR 0164 said that `zone-clock.ts` was
the only zone reading exception of `check-format`, but `apps/web/src/i18n/request.ts` and
`workspace-fields.tsx` kept their own `Intl.DateTimeFormat`: they read the server zone and that
of the browser with `Intl.DateTimeFormat().resolvedOptions()`. Now they use `deviceTimeZone()`, of the
reader. The exception of `request.ts` was deleted, and that of the form was left only with
`Intl.DisplayNames`, which names currencies and languages. The rule `check-zone-reader` no longer lets
any `DateTimeFormat` outside the reader and `format.ts` through, and its test says so. The note of ADR 0164
is now true.

**3. The text of the date and the time.** `core` had no public way of writing an
`AAAA-MM-DD` date: `format.ts` writes for people, according to the language, and `dateAt` built it inside. Now
`point` returns the date and the time written with the same function `dateAt` uses, and
`compare-times.ts` no longer has its own zero padding. It only adds to them the fraction the
text brings. `dates.ts` (`fromDayNumber`) keeps writing calendar dates without a zone with its own: it does not
read a zone, and moving it to `core` is another change.

**4. `isTimeZone` has its test** in `apps/web/src/lib/workspace-settings.test.ts`: it accepts an
IANA name, an alias and a fixed offset; it rejects a zone that does not exist, an empty one, one with a space
and one of more than 64 letters; each zone `Intl.supportedValuesOf("timeZone")` lists is accepted and
can be read by the reader (`isKnownTimeZone` and `dateAt`), and the settings schema returns the key
`timezone`.

## Note of 2-Jan-2027: the form for series asks by day

The form for series asks where each UTC day starts, and not at the edges of each hour. In the day of a change it finds the
instant it changes at, once. It assumes that no zone changes its offset twice within a day: of the 599 names of the time zone
database, none has done it in less than two days.

The formulas of a table or of a widget ([ADR 0520](0520-a-table-has-columns-calculated-with-a-formula.md)) and the day each row
falls on now use it too. They asked `Intl` once or twice for each row. With 100,000 rows with an instant, `HOUR` and `WEEKDAY`
went from about one second to about a tenth of one, also when those rows are spread over four years.
