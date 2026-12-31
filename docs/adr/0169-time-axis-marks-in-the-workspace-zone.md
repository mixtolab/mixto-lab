# 0169. The marks of a time axis, in the workspace's zone

Phase and task: Fix

Date: 2026-11-26. Status: accepted, reviewed. Fix. No sensitive path touched.

## Context

On time axes ECharts 6.1.0 decides **where** ticks go by the drawing machine's zone (`createIntervalTicks` in
`echarts/lib/scale/Time.js` uses `getHours`, `setDate` and the like). Each tick wrote workspace time
correctly (ADR 0164), but an `America/Santiago` workspace viewed from another zone showed "21:00" where
a midnight belonged.

## Decision

**1. The layer computes the marks** (`packages/charts/src/time-ticks.ts`). A new `core` module,
`zone-clock.ts`, reads the zone's wall clock: `zoneClock(zona)` gives an instant's wall time and offset
(`at`) and a day's first instant (`startOfDay`). A nonexistent zone, and anything outside years 0001 to
9999, raise `AppError` with reason.

**It lives in `core` as the intended single reader** (orchestrator's decision, 26-Nov-2026). Main
already had three `Intl` zone readers (`query/dates.ts`, `query/cache-expiry.ts`,
`platform/jobs/query-run-prune.ts`), and task 7, merged before this fix, added a fourth
(`query/compare-times.ts`). `charts` cannot import `query`, so a reader in the layer would be a fifth.
Everyone can use `core`, and `format.ts` is the wrong place: it writes text, no calendar math.
`check-format` grants this file its exception, and the layer uses no `Intl`. **This task does not
migrate the other readers:** a separate fix will.

- **Steps:** millisecond, second, minute, hour (1, 2, 3, 4, 6, 12), day (1, 2, 4), week (1, 2), month
  (1, 2), quarter (1, 2) and year (1 to 5,000). The first step at most a tenth shorter than the
  library's computed tick spacing (span over `splitNumber`, bounded by `minInterval` and `maxInterval`).
  **No new granularity key:** for ticks no finer than a week use `minInterval`.
- **A day starts at its first instant.** A repeated midnight uses the first. A nonexistent one
  (`America/Santiago` jumps 23:59 to 01:00) uses the first instant past it. A day the zone skipped
  entirely (`Pacific/Apia`, 30-Dec-2011) starts where the next does and yields no double tick.
- **Within the day,** ticks are round hours, minutes or seconds of the zone clock. A repeated hour
  yields both ticks, a nonexistent one none. With hour steps each day also has its start tick, midnight
  or not.
- **The week** starts on the workspace's day (`workspace.week_start`, 1 to 7).
- Multi-day or multi-week ticks count from a fixed date, months and years from January and year 0:
  zooming or panning does not move them.
- **Cap:** the step is never fine enough to yield more than 1,000 ticks (`MAX_TIME_TICKS`), even if
  `splitNumber` asks; only hour-step day starts add to it. A span outside years 0001 to 9999 has no
  ticks: just the two edges.

**2. Delivery: overriding the time scale's `getTicks`** (`time-scale.ts`). Another change proposed fixed
ticks or, failing that, a category axis.

- The library has public fixed ticks (`axisLabel.customValues`, `axisTick.customValues`), but as a
  static list while the library decides the axis span, which changes with zoom (`dataZoom` is
  registered), legend series hiding and bar widening. Out-of-span items are dropped
  (`parseTickLabelCustomValues` in `coord/axisTickLabelBuilder.js`), so zooming in could leave none.
  Rebuilding needed listening to every cause, reading the span from internals and redrawing.
- A category axis would lose the time scale: proportional distances, instant zoom and empty points.
- `getTicks` is where the library asks for ticks (labels, tick lines, grid, minor ticks), with the
  current span. No state to go stale.

**3. The calendar travels in `useUTC`.** It is the only option key the library passes to the scale as
is, so each chart carries its own (nothing global). The layer puts
`{ mxCalendar: { timeZone, weekStart } }` there. Options still cannot write `useUTC`. To the rest of the
library it is truthy, meaning UTC. In 6.1.0 it is read
(`grep -rnE "useUTC|isUTC" node_modules/.pnpm/echarts@6.1.0/node_modules/echarts/lib`) by the time scale
(its ticks, replaced, and factory labels) and the tooltip (a time value without `valueFormatter`, and a
string `formatter`). The layer installs its labels and `valueFormatter` and rejects option `formatter`s
(ADR 0164); `written-values.test.ts` fails on a drawn figure the formatter did not write.

**4. One zone.** `@mixto/core`'s `Formatter` now exposes its `timeZone`, used by the ticks: hours cannot
be written in one zone and ticks placed in another. Week start enters via `ChartValues.weekStart`,
passed from the workspace through `ChartFormatProvider`. No saved document changes.

**5. Without a zone** (browser does not know the workspace's, ADR 0164, point 3) the library's ticks
remain: no label states a time, all say there is no zone.

**6. Options cannot fix ticks** on a time axis: `customValues` is rejected.

## How it is checked

- `packages/charts/src/time-ticks.test.ts`, browserless: reads ticks of charts built by the layer. A
  case per `GRANULARITIES` entry, `America/Santiago`'s two clock changes, Apia's skipped day, Monday and
  Sunday weeks, zoom, new data, theme, bars, `minInterval`, cap and out-of-range years. Each case
  requests two distant zones, so it goes red without the fix on any machine zone.
- `packages/core/src/zone-clock.test.ts`: the two clock changes, nonexistent and repeated midnight,
  skipped day, nonexistent zone and out-of-range years.
- `e2e/graficos-marcas.spec.ts`, on desktop and phone: browser in `Asia/Kolkata`, workspace in
  `America/Santiago`, and every painted label is a workspace midnight.

The chart sample adds a time axis (proposal, not requested: needed to use and walk through it). The
library gallery (`apps/chart-gallery`) does not use the layer and is unchanged.

## What is assumed, and what happens if it fails

No data is ever lost or changed: a tick is just where a line is drawn.

- That `TimeScale.getTicks`, `_useUTC`, `_interval` and `_approxInterval` remain as in 6.1.0,
  `package.json`'s exact version. If the method disappears the layer fails at load; if the rest changes,
  `time-ticks.test.ts` goes red.
- That no zone changes offset twice between consecutive days. If it did, a tick that day could shift or
  go missing; each would still state its own time.
- That browser and server have similar zone data. A browser with old rules places ticks and writes times
  by its own: mutually consistent.

## For the tasks that follow

- `timeTicks` builds a zone reader on every tick request, several per draw. Cost not measured. If it
  matters, keep one reader per chart.
- **Zone reader fix:** move `query`'s and `platform`'s to `zoneClock`. To get an instant's day, divide
  `at(instante).wall` by one day.
- **Task 14 (series):** with per-period data, pass the period length as `minInterval`, so the axis shows
  no hours between weeks. One tick per weekly point regardless of span would be a new declarative key.
- Time axis labels always show short date and time (ADR 0164, point 12). In narrow boxes they overlap
  unless the widget sets `axisLabel.hideOverlap`. Showing only date or month per tick is a design
  decision for that task.
- Minor marks (`minorTick`) divide the span between ticks equally: between month starts they do not land
  on whole days.

## Changes from the review

- **Fractional-millisecond spans now draw.** The axis starts and ends with the data, and millisecond
  instants can have decimals (microsecond values, second calculations), also after zooming.
  `zoneClock().at` reads only whole milliseconds and threw `date_out_of_range`: the whole chart stopped
  drawing, though main's layer drew it. `timeTicks` now computes with the span's first and last whole
  milliseconds, where ticks can fall. `zone-clock`'s contract is unchanged.
- **Tests:** `time-ticks.test.ts` adds fractional data (days and hours), a pre-1970 fraction, percentage
  zoom on a fractional span, a span with no whole millisecond and an empty or dataless series. Also a
  fixed-seed test: 400 spans, half near today, half anywhere in years 0001 to 9999, from one millisecond
  to about 10,000 years, in ten zones, any week start. None throws, and every tick is a whole span
  millisecond, unrepeated, on a round zone hour or day start. Without the fix all six went red.
- **Measured in review:** with main's layer and the branch's app, `graficos-marcas.spec.ts` goes red on
  desktop and phone. `zone-clock` matches `query`'s, `platform`'s and task 7's `compare-times.ts`
  readers in 22 zones (F2 log). No `Intl.supportedValuesOf("timeZone")` zone changes offset twice within
  48 hours from 1850 to 2040, sampled every 6 hours: the assumption above could not be provoked.

## Note of 27-Nov-2026: the single reader (ADR 0187)

The fix moved the four `query` and `platform` readers and settings zone validation to `zoneClock`. The
reader adds `instantsAt`, `dateAt`, `isKnownTimeZone` and a form for series; `startOfDay` is now
`instantsAt`'s first instant at midnight, same behavior. `zone-clock.ts` remains `check-format`'s only
zone-reading exception (it also reads the machine zone, `deviceTimeZone`), and the new
`check-zone-reader` rule goes red on any other.
