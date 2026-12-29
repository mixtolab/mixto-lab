# 0169. The marks of a time axis, in the workspace's zone

Date: 2026-11-26. Status: accepted, reviewed. Fix. It touches no sensitive path.

## Context

On a time axis, ECharts 6.1.0 decides **where** the marks go using the zone of the machine that draws
(`createIntervalTicks`, in `echarts/lib/scale/Time.js`, uses `getHours`, `setDate` and the like). Each
mark wrote the time correctly in the workspace's zone (ADR 0164), but a workspace in `America/Santiago`
seen from another zone showed "21:00" where there should have been a midnight.

## Decision

**1. The layer computes the marks** (`packages/charts/src/time-ticks.ts`). A new module of `core`,
`zone-clock.ts`, reads the zone's wall clock. For an instant, `zoneClock(zona)` gives the wall clock
time and the offset (`at`), and it gives the first instant of a day (`startOfDay`). A zone that does not
exist, and anything that falls outside the years 0001 to 9999, are an `AppError` with its reason.

**It goes in `core` and is meant to be the only reader** (the orchestrator's decision, 26-Nov-2026).
In main there were already three zone readers written with `Intl` (`query/dates.ts`,
`query/cache-expiry.ts` and `platform/jobs/query-run-prune.ts`), and task 7, which got in before this
fix, added a fourth (`query/compare-times.ts`).
`charts` cannot import `query`, so writing it in the layer would have been the fifth. `core` can be
used by everyone, and `format.ts` is not the place: it writes text, it does no calendar calculations.
`check-format` gives this file its exception, and the layer does not use `Intl`. **This task does not
migrate the other readers:** that goes in a separate fix.

- **Steps:** millisecond, second, minute, hour (1, 2, 3, 4, 6, 12), day (1, 2, 4), week (1, 2),
  month (1, 2), quarter (1, 2) and year (from 1 to 5,000). The first step is taken that is not more than
  a tenth shorter than what the library computes between two marks (the span divided by `splitNumber`,
  bounded by `minInterval` and `maxInterval`). **There is no new granularity key:** whoever wants marks
  no finer than the week uses `minInterval`.
- **A day starts at its first instant.** If midnight repeats, the first one counts. If it does not
  exist (`America/Santiago` jumps from 23:59 to 01:00), the first instant whose clock has already passed
  it. A day that the zone skipped entirely (`Pacific/Apia`, 30-Dec-2011) starts where the next one does
  and does not give two marks.
- **Within the day,** the marks are the round hours, minutes or seconds of the zone's clock. The
  repeated hour gives its two marks and the one that does not exist gives none. With steps of hours,
  each day also has the mark of its start, including a day that has no midnight.
- **The week** starts on the day the workspace says (`workspace.week_start`, 1 to 7).
- Marks of several days or weeks are counted from a fixed date, and those of months and years from
  January and from year 0: on zooming or moving the axis they do not change place.
- **Cap:** the step is never so fine that the span asks for more than 1,000 marks (`MAX_TIME_TICKS`),
  even if the option asks for more with `splitNumber`; only the day starts of a step of hours are added
  on top. A span outside the years 0001 to 9999 has no marks: the two edges remain.

**2. How they are handed over: by answering `getTicks` of the time scale** (`time-scale.ts`). Another
change proposed fixed marks or, if that was not possible, a category axis.

- The library has public fixed marks (`axisLabel.customValues` and `axisTick.customValues`), but they
  are a static list, and the library decides the span of the axis. The span changes with zoom
  (`dataZoom` is registered), on hiding a series from the legend and when bars widen the axis. Items of
  the list that fall outside are discarded (`parseTickLabelCustomValues`, in
  `coord/axisTickLabelBuilder.js`), so on zooming in there could be none left. Rebuilding the list
  required listening to every cause, reading the span from an internal piece and drawing again.
- A category axis would lose the time scale: proportional distances, zoom by instant and points without
  data.
- `getTicks` is where the library asks for the marks (labels, tick lines, grid and minor marks), with
  the span the axis has at that moment. There is no state to fall behind.

**3. The calendar travels in `useUTC`.** It is the only key of the option that the library hands to the
scale as it comes, so each chart carries its own (nothing global). The layer puts
`{ mxCalendar: { timeZone, weekStart } }` there. An option still cannot write `useUTC`. For the rest of
the library it is a truthy value, which asks for UTC. In 6.1.0 it is read
(`grep -rnE "useUTC|isUTC" node_modules/.pnpm/echarts@6.1.0/node_modules/echarts/lib`) by the time
scale, for its marks (which are replaced) and its factory labels, and by the tooltip, to write a time
value without a `valueFormatter` and for a `formatter` given as text. The layer puts its labels and its
`valueFormatter` and rejects the `formatter` of an option (ADR 0164); `written-values.test.ts` fails on
a drawn figure that the formatter did not write.

**4. A single zone.** `Formatter` of `@mixto/core` now says its `timeZone`, and the marks use that one:
one cannot write the hours in one zone and put the marks in another. The first day of the week enters
in `ChartValues.weekStart`, and in the app it comes down from the workspace through
`ChartFormatProvider`. No saved document changes.

**5. Without a zone** (the browser does not know the workspace's one, ADR 0164, point 3) the library's
marks remain: no label says a time, they all say there is no zone.

**6. An option does not fix marks** on a time axis: `customValues` is rejected.

## How it is checked

- `packages/charts/src/time-ticks.test.ts`, without a browser: it reads the marks of the chart built by
  the layer. There is a case for each of the `GRANULARITIES`, the two clock changes of
  `America/Santiago`, the skipped day of Apia, weeks from Monday and from Sunday, zoom, new data, theme,
  bars, `minInterval`, cap and years out of range. Each case asks for two distant zones, so it goes red
  without the fix whatever the machine's zone.
- `packages/core/src/zone-clock.test.ts`: the two clock changes, the midnight that does not exist and
  the one that repeats, the skipped day, the zone that does not exist and the years out of range.
- `e2e/graficos-marcas.spec.ts`, on desktop and phone: browser in `Asia/Kolkata`, workspace in
  `America/Santiago`, and every painted label is a midnight of the workspace.

The chart sample adds a time axis (a proposal: the plan did not ask for it; it was needed to use it and
walk through it). The library gallery (`apps/chart-gallery`) does not use the layer: it does not change.

## What is assumed, and what happens if it fails

In no case is data lost or changed: a mark is where a line is drawn.

- That `TimeScale.getTicks`, `_useUTC`, `_interval` and `_approxInterval` stay as in 6.1.0, the exact
  version of `package.json`. If the method disappears, the layer fails on loading; if the rest changes,
  `time-ticks.test.ts` goes red.
- That a zone does not change its offset twice between two consecutive days. If it did, a mark of that
  day could end up shifted or missing; each one would still say the time it points at.
- That the browser and the server have similar zone data. A browser with old rules places the marks and
  writes the times with its own: they match each other.

## For the tasks that follow

- `timeTicks` builds a zone reader every time the library asks for the marks, and it asks several times
  per drawing. Its cost was not measured. If it weighs, the reader can be kept, one per chart.
- **The fix of the zone readers:** move those of `query` and `platform` to `zoneClock`. Whoever needs to
  know the day of an instant divides `at(instante).wall` by one day.
- **Task 14 (series):** with data per period, pass the length of the period in `minInterval`, so that
  the axis does not mark hours between two weeks. If a series has weekly data and one mark per point is
  wanted, without choosing the step by the span, that would be a new declarative key.
- The labels of a time axis always say short date and time (ADR 0164, point 12). In a narrow box they
  overlap if the widget does not ask for `axisLabel.hideOverlap`. A shape that says only the date or
  the month depending on the mark is a design decision for that task.
- Minor marks (`minorTick`) split what lies between two marks into equal stretches: between two month
  starts they do not fall on whole days.

## Changes from the review

- **A span with a fraction of a millisecond is drawn.** The axis starts and ends where the data does,
  and an instant in milliseconds can have decimals (a value with microseconds, a calculation with
  seconds), also when zooming on it. `zoneClock().at` only reads whole milliseconds and threw
  `date_out_of_range`: the whole chart stopped being drawn, although with main's layer it was drawn.
  `timeTicks` now does its calculations with the first and last whole millisecond of the span, which is
  where a mark can fall. The contract of `zone-clock` does not change.
- **Tests:** `time-ticks.test.ts` adds data with a fraction (of days and of hours), a fraction before
  1970, zoom by percentage over a span with a fraction, a span without any whole millisecond and a
  series that is empty or has no data. It also adds a test with spans generated with a fixed seed: 400
  spans, half near today and the other half anywhere in the years 0001 to 9999, from one millisecond to
  some 10,000 years, in ten zones, with any first day of the week. None throws, and every mark is a
  whole millisecond of the span, without repeats, on a round hour of the zone or at the start of a day.
  Without the fix, all six went red.
- **Measured in the review:** with main's layer and the branch's app, `graficos-marcas.spec.ts` goes
  red on desktop and phone. `zone-clock` matches the readers of `query`, of `platform` and task 7's
  `compare-times.ts` in 22 zones (F2 log). No zone of `Intl.supportedValuesOf("timeZone")` changes its
  offset twice in less than 48 hours between 1850 and 2040, looked at every 6 hours: the assumption
  above could not be provoked.

## Note of 27-Nov-2026: the single reader (ADR 0187)

The fix moved to `zoneClock` the four readers of `query` and `platform`, and the validation of the zone
in the settings. The reader adds `instantsAt`, `dateAt`, `isKnownTimeZone` and a form for series;
`startOfDay` is now the first instant of `instantsAt` at midnight, with the same behavior.
`zone-clock.ts` is still the only zone-reading exception in `check-format` (it also reads the machine's
zone, `deviceTimeZone`), and the new rule `check-zone-reader` goes red on any other.
