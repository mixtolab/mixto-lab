# 0164. The single format function

Date: 2026-11-26. Status: in main, not reviewed. F2 task 11. What is marked as a proposal was not asked
for by the plan.

## Context

The rationale of F2 ("Format and theme") asks for a single format function for the whole product: number,
currency, percent, compact form, decimals, dates and durations. The form comes from the column settings of
the dataset (ADR 0038) and the widget can change it. Before this task formatting was spread around:
`formatBytes` in the file upload, `sizeOf` and `format.number` in the estimate notice, next-intl's
formatter in 15 files of the app and texts like `{ms} ms` or `{percent} %` in the messages. What the rule
of point 8 flags in the main the task started from (`936a0a03`), not counting its exceptions: 33 uses in
16 files, 15 of them with next-intl's formatter. Task 25 entered in parallel and added one file and 3 uses
(`ui-catalog.tsx`): the rule flagged them on merging main and they were also moved. The figures come from
passing the rule's `formatUses` over `git show <commit>:<archivo>` for each product file (the script is in
the PR).

## What was decided

**1. It lives in `@mixto/core`** (`packages/core/src/format.ts`). It is the only package that the app, the
widgets and the chart layer already declare, so none adds a dependency and `pnpm-lock.yaml` does not
change. Browser components already load `core`. A new package (`format`) would have been tidier, but it
changed the lock, which in parallel belonged to task 25. The module imports nothing from `node:`, and the
rule of point 8 checks it.

**2. How it is used.** `createFormatter({ locale, timeZone?, currency? })` fixes the environment;
`.of(formato)` prepares the `Intl` objects and returns the function that writes each value. There is no
global cache. Each prepared function keeps at most 101 number formats (one per number of decimals, from 0
to 100) and one scientific one: the cap comes from the form, no other is needed. A language `Intl` does not
know, a zone that does not exist, a currency that is not three capital letters or decimals outside 0 to 10
are a `RangeError` when building it. The language is checked on purpose: `Intl` swaps an unknown one for
the machine's, without warning, and the server's is not the browser's.

**3. The result is a text or a reason.** `{ ok: true, text }` or `{ ok: false, reason }`, with `missing`,
`not_a_number`, `infinite`, `invalid`, `out_of_range`, `too_large`, `no_currency` and `no_time_zone`. Never
an empty text, "NaN" or "∞". `core` has no text catalog: those of each reason are in the keys
`format.reasons` (es and en), and a test compares the two lists. Without a time zone in the environment, an
instant is not written with the machine's; without a currency, an amount does not invent one.

`createFormatter` rejects a zone the computer does not know. In the interface that does not bring the screen
down: `lib/format.ts` goes on without a zone and each instant says «sin zona horaria». **It assumes** that
the workspace's zone, which the server validates, also exists in the browser; if not (a browser older than
the server), that text is seen, never the time of another zone. `lib/format.test.ts` tests it.

**4. Semantics.**

- **Exact decimal text.** `integer` and `decimal` values that arrive as text go to `Intl` as text, without
  `Number()`, and lose no figures. From 310 integer digits `Intl` writes "∞": it is cut earlier, at 300,
  and `too_large` is said. The connector contract lets up to a thousand arrive.
- **Empty decimals** mean "whatever it brings" (ADR 0038), also in percent: `1234.5600` keeps all four. A
  **currency** without fixed decimals uses those of the currency (0, 2 or 3), and the **compact** form, at
  most one. `Intl` goes up to 100 decimals: a value smaller than one that needs more is written in
  scientific notation, because rounded it would say zero; a larger one is rounded.
- **Percent:** the value is a fraction (`0.25` is 25 %), as `share` and `ratio` come out of the shape
  engine (ADR 0160).
- **Negative zero** and whatever rounds to zero go without a sign.
- **Variation** (`signed`, proposal): what goes up carries "+" and zero carries no sign. The sample of
  variations in the catalog (task 25) asked for it and the comparisons will ask for it.
- **Dates.** A date without a time and a `datetime` without `Z` are written as they come, without a zone.
  With `Z` (or a `Date`) it is an instant and it is converted to the environment's zone (the contract ADR,
  `values.ts`). A date without a time does not get a midnight invented for it. The calendar is always the
  Gregorian one. An instant that in its zone falls before year 1 is `out_of_range`: `Intl` would write it as
  year 1. `24:00:00` is written as 24, not as midnight. Fractions of a second are not shown. `Intl` does
  the zone arithmetic; that of `packages/query/src/dates.ts` was not copied.
- **Durations** (proposal: the plan did not say the unit). The input says its unit (milliseconds, seconds,
  minutes, hours or days), it is rounded to the millisecond and written in days, hours, minutes, seconds
  and milliseconds, only the parts that are not zero; a zero is said in the unit it was counted in
  («0 ms»). `Intl.DurationFormat` is not used: Node 24 has it
  (`node -p "typeof Intl.DurationFormat"`), but not all the browsers the app runs on. With `ar-EG`, "one
  day" is a word without a number and `Intl` swallows the minus sign: the function puts it in front. Its
  test found it.
- **Sizes** (`bytes`, proposal): in steps of 1024, up to terabytes.
- **How long ago** (`relative`): the units and the rounding of next-intl, which is what was there.

**5. Column and widget.** `resolveFormat(columna, cambio)` starts from the type, puts the column's setting
on top of it and the widget's change on top of that. Each piece (form, decimals, compact, date style, unit)
is changed separately. A form that does not fit the type, saved or asked for, is set aside and the one
below remains; `formatKindFitsType` lets whoever validates warn of it. Text, boolean, JSON and binary have
no form (`null`). **No saved document changes:** compact, duration and size only come in through what the
widget changes, so `dataset-definition` stays at version 2.

**6. Which language, zone and currency.** The function does not choose them: it receives them.

- In the administration interface (`lib/format.ts`), the **language is the screen's** (the person's first,
  ADR 0008): a sentence in one language with the date in another is not understood.
- The **zone** is the workspace's. Before, the server screens of connections, datasets and members showed
  times in the server's zone (only audit used the workspace's): **that changes with this task**. In the
  browser it already came from the workspace (`app/w/[slug]/layout.tsx`). Outside a workspace (the
  account) there is only "how long ago", which does not depend on the zone.
- The **data of a dataset** on a page will be formatted by whoever draws (tasks 8 and following) with the
  language, the zone and the currency **of the workspace**, as the rationale says. Nobody draws them yet.

**7. Which version fixes the texts.** The expected texts of `format.test.ts` are written by hand and hold
for **Node 24.22.3 (ICU 79.1, CLDR 49.0)**, that of the image (`deploy/server/Dockerfile`) and of the
control machine (`node -p "[process.version,process.versions.icu,process.versions.cldr]"`). `.nvmrc` says
only `24`: if a later 24 brings other language data, the test goes red and shows the change. It was seen
when writing them: what was noted from memory (the typographic apostrophe of `de-CH` and a narrow space
before "PM") is not what this version writes.

**The browser brings its own language data.** The same value can come out differently on the server and in
the browser (a space, a separator, an abbreviation). Measured on 2026-11-26 with a loose script, which is in
the PR (the module built with esbuild and evaluated in Node and in Playwright's Chromium, with `es`, `en`,
`de-CH`, `fr-FR`, `ar-EG` and `en-IN`): in Chromium 153.0.8010.12 against Node 24.22.3, of 156 cases 2 come
out differently, the time ones of `en-IN` ("PM" in Node, "pm" in Chromium). In `es` and `en`, the
interface languages, none. Safari and Firefox were not measured. No data changes; on a screen painted on
both sides a hydration warning may appear and the browser's text wins. That already happened with
next-intl. The function also asks for `signDisplay: "negative"` and exact decimal text (ECMA-402 of 2023):
a browser without that throws `RangeError` when building a number format; it does not show changed figures.

**8. The rule.** `scripts/check-format.mjs`, which runs in `scripts/check-format.test.mjs` (with `pnpm test`
and the gate), looks at `apps/web/src` and `packages/*/src` without tests. Outside `format.ts` it does not
allow using `Intl` (except `Collator`, `Locale`, `supportedValuesOf` and the types), `toLocale…String`,
`toDateString`, `toTimeString`, `toUTCString`, `toFixed`, `toPrecision`, `useFormatter` or `getFormatter`.
Each exception says file, use and reason, and an unused one goes red. It reads text: it does not see an
exception misused inside its own file, or a format built by hand with `String()` or templates.

**Exceptions** (they write no values for people): the zone arithmetic of `query` (`dates.ts`,
`cache-expiry.ts`) and of the history cleanup; the validation of a zone; the server's zone and the
browser's; the names of currencies and languages of the lists (`Intl.DisplayNames`); a CSS measure; and
development warnings. The names of the days of the form did move to the function.

## The charts

ECharts writes numbers and dates on its own. Since `@mixto/charts` is its only door (ADR 0142), the
function is hooked there and not in each widget.

**9. What the layer receives.** `createChart` asks for `values`: `format`, a `Formatter` from
`createFormatter`, and `reasonText`, the text of each reason. In the app
`components/charts/chart-format.tsx` builds them with the language, the zone and the currency **of the
workspace**, which the layout sends down with the screen; the reasons come from `format.reasons` in the
screen's language. The layer has no texts of its own for this. The object is the same while its values do
not change: a screen that is asked for again does not build the chart again. A zone the browser does not
know is treated as in the rest of the interface (point 3).

**10. The option is only data.** Each axis (`xAxis`, `yAxis`), each series and each `visualMap` can say
`valueFormat`, a whole `ValueFormat` without extra keys; anywhere else it is rejected. The layer installs
its functions **always**, whether it is declared or not:

- a numeric axis without a form is a number with whatever decimals it brings; a time one, short date and
  time; a **category** one without a form shows the category as it comes (it is a name: a year carries no
  thousands separator). With a form, the category is formatted on the marks, the header and the name of
  the tooltip and in the summary;
- a series without a form uses that of its value axis; that of a heat map, that of the scale (and the other
  way round); in a pie and a funnel, number. There the factory label is the name and it is not touched;
- with two numeric or time axes, each part of the pair is written with that of its axis;
- what a pointer points at arrives unrounded: with "whatever decimals it brings", it is rounded to two more
  than the drawn marks (four digits if there are no marks). The continuous scale, to a thousandth of its
  range.

The axis marks, the data labels (also the one at the end of a line), the tooltip, the pointer, the scale of
the heat map and the summary for screen readers are written this way.

**11. What is written by hand is rejected.** Every key matching `/formatter|precision/i`, whether function
or template, and `useUTC`. A test reads the types of ECharts 6.1.0 and requires a case for each key of that
name they declare: `formatter`, `valueFormatter`, `labelFormatter`, `pageFormatter`, `itemNameFormatter`,
`formatterParams`, `precision`, `labelPrecision` and `percentPrecision`. `check-format` also does not allow
writing a property with the name of one of the library's formatters outside `value-format.ts`. That part of
the rule reads text: it does not see the shorthand form (`{ formatter }`); the layer cuts that one on
drawing.

**12. Time axis.** ECharts reads a text without a zone in the browser's local time, and of an offset like
`+05:30` it swallows the minutes (`parseDate`, in `echarts/lib/util/number.js`). A time axis only accepts
milliseconds, `Date` or ISO text in `Z`, in the data of each series, `min`, `max`, the pointer and the zoom;
it does not admit `dataset` or `encode` (they could not be checked), and its form is `datetime`. A date
without a time goes on a category axis with the `date` form, which is written as it comes. **Where** each
mark falls is decided by the library with the browser's zone: each one says the workspace's time correctly,
but it may not be a round hour there.

**13. Two places without a formatter.** The summary for screen readers joins the values as they arrive
(`value.join`), and the tooltip of a data point uses the raw category as its name. `spoken-values.ts`
registers one stage before and another after the summary's, between which each series hands over its
values already written, and wraps each series' `formatTooltip` to change that name. In the summary, ";"
goes between one value and the next: the comma is the decimal mark of many languages. **It assumes** that
ECharts 6.1.0, the exact version of `package.json`, keeps building both this way; if another version
changes it, `written-values.test.ts` goes red. What would be seen is an unformatted value, not a different
piece of data.

An infinity or a `NaN` is not drawn: the library treats them as a missing value. The reason is seen where
it does draw something the function cannot write (a category that is not a date on a `date` axis).

**How it is checked.** `written-values.test.ts` draws the samples, the variants and cases with big figures
and dates, and fails on any figure that the formatter did not write, in what is drawn or in the summary.
`exact-values.test.ts` compares hand-written texts with the real function. The walks `graficos` and
`graficos-telefono` record what is painted on the canvas (`fillText`) with the workspace in `es` and the
screen in `en`.

## What does not go through the function yet, and why

- **The ICU marks of the messages** (`{count, plural, one {# fila} other {# filas}}` and
  `{minutes, plural, …}`). The number is part of the grammar of the sentence: next-intl chooses the plural
  and writes the number in the screen's language, which is the same one the function would use. Taking it
  out would force choosing the plural by hand in each place. Those that carried a unit by hand (`{ms} ms`,
  `{percent} %`, the age in seconds and `{megabytes, number} MB`) did move.
- **The results grid** shows the values as they arrive, on purpose (ADR 0029): it is the view of whoever
  builds the query and they have to see what the source returned.
- **Loose numbers** that the interface puts as they are (a row count in a list): they are not formatted
  anywhere.
- **The library gallery** (`apps/chart-gallery`) is not product (ADR 0142).

## For the tasks that follow

- **Task 8 and widgets:** format with `createFormatter` with the language, the zone and the currency of the
  workspace, and `resolveFormat` over the columns of the shape's result. Prepare one function per column,
  not per cell. The text of each reason comes from `format.reasons`.
- **Chart widgets:** build the option only with data and one `valueFormat` per axis, series or scale (what
  `resolveFormat` gives over the column), and pass `Chart` its option; the app already puts in the
  workspace's values. A date without a time goes on a category axis with the `date` form.
- A pie or funnel label that besides the name says the value or the percent cannot be asked for yet: it
  would be a new declarative key of the layer, not a template.
- A component of the library that writes values and is registered later (zoom with a bar, marks, piecewise
  scale) comes in with its hook in `value-format.ts` and its case in `written-values.test.ts`.
- If time marks on round hours of the workspace are wanted, the layer will have to compute them.
- **The widget contract:** if the options keep a `FormatOverride`, their schema uses the exported lists
  (`VALUE_FORMAT_KINDS`, `DATE_STYLES`, `TIME_STYLES`, `DURATION_UNITS`) and carries the version and the
  conversion of the type (ADR 0157).
- There is no `duration` as a column format of the dataset. If the dataset is to declare it, that is version 3
  of `dataset-definition`, with its conversion.
- There is no "change the currency" per widget: changing the label of an amount without converting it would
  falsify it. Columns keep no currency; today it is the workspace's.
- A zone written as a fixed offset or a language with extensions (`-u-nu-latn`) go to `Intl` as they are.

## Note of 2026-11-26 (F2 task 9)

It changes where three things live, not what the function does: `format.ts` no longer imports anything at
run time and is loaded on its own as `@mixto/core/format`; `tolerantFormatter` (point 3) is in it, not in
the app's `lib/format.ts`, so that a widget can use it too; and `ChartFormatProvider` (point 9) is in
`components/charts/chart-format-provider.tsx`. Widgets receive the language, the zone, the currency and the
week start of the workspace as data. See [ADR 0166](0166-the-page-viewer.md).

## Note of 26-Nov-2026: version 3 already exists (ADR 0176)

Version 3 of `dataset-definition` was taken by the column of the range. A per-column `duration` format goes
in version 4, with its conversion from 3.

## Note of 26-Nov-2026

The last sentence of point 12 no longer holds, and of "For the tasks that follow" the part about the marks
on round hours of the workspace is done: **where** each mark of a time axis falls is computed by the layer
in the workspace's zone, and `Formatter` says which it is (`timeZone`). What the layer receives (point 9)
adds the first day of the week, and an option does not fix marks with `customValues`. `useUTC`, which an
option still cannot write (point 11), is now used by the layer. See
[ADR 0169](0169-time-axis-marks-in-the-workspace-zone.md).

## Note of 27-Nov-2026: without exceptions for zone arithmetic (ADR 0187)

The exceptions for the zone arithmetic of `query` and of the history cleanup, the one for the validation of
a zone and those for the server's zone and the browser's were deleted. Those files read with `zoneClock`,
`isKnownTimeZone` and `deviceTimeZone` of `@mixto/core`, and `zone-clock.ts` is the only file, outside
`format.ts`, that uses `Intl.DateTimeFormat`. The workspace form keeps its exception only for
`Intl.DisplayNames`. A separate rule, `scripts/check-zone-reader.mjs`, goes red on any `DateTimeFormat`
outside the reader and `format.ts`.
