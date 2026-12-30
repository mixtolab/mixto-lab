# 0164. The single format function

Phase and task: F2 · 11

Date: 2026-11-26. Status: in main, not reviewed. F2 task 11. Anything marked as a proposal was not
requested by the plan.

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
development warnings. The form's day names did move to the function.

## The charts

ECharts writes numbers and dates itself. Since `@mixto/charts` is its single entry point (ADR 0142), the
function is hooked there, not per widget.

**9. What the layer receives.** `createChart` asks for `values`: `format`, a `Formatter` from
`createFormatter`, and `reasonText`, each reason's text. In the app `components/charts/chart-format.tsx`
builds them with the **workspace's** language, zone and currency, sent by the layout with the screen;
reasons come from `format.reasons` in the screen language. The layer has no texts of its own for this.
The object stays the same while its values do: a refetched screen does not rebuild the chart. A zone
unknown to the browser is handled as elsewhere (point 3).

**10. The option is only data.** Each axis (`xAxis`, `yAxis`), each series and each `visualMap` can say
`valueFormat`, a full `ValueFormat` without extra keys; elsewhere it is rejected. The layer **always**
installs its functions, declared or not:

- a numeric axis without a format shows numbers with their own decimals; a time one, short date and
  time; a **category** one shows the category as is (a name: years take no thousands separator). With a
  format, categories are formatted on ticks, tooltip header and name, and in the summary;
- a series without a format uses its value axis's; a heat map's uses the scale's (and vice versa); pie
  and funnel, number. Their factory label is the name, left untouched;
- with two numeric or time axes, each pair member uses its axis's format;
- pointer values arrive unrounded: with own decimals, rounded to two more than drawn ticks (four digits
  without ticks). Continuous scales, to a thousandth of their range.

Axis ticks, data labels (end-of-line too), tooltip, pointer, heat map scale and screen-reader summary
are written this way.

**11. Handwritten formatting is rejected.** Every key matching `/formatter|precision/i`, function or
template, and `useUTC`. A test reads ECharts 6.1.0's types and requires a case per declared key of that
name: `formatter`, `valueFormatter`, `labelFormatter`, `pageFormatter`, `itemNameFormatter`,
`formatterParams`, `precision`, `labelPrecision` and `percentPrecision`. `check-format` also forbids
writing a property named like a library formatter outside `value-format.ts`. That rule reads text: it
misses shorthand (`{ formatter }`); the layer strips that at draw time.

**12. Time axis.** ECharts reads zoneless text as browser local time and drops the minutes of offsets
like `+05:30` (`parseDate`, in `echarts/lib/util/number.js`). Time axes accept only milliseconds, `Date`
or ISO `Z` text, in series data, `min`, `max`, pointer and zoom; `dataset` and `encode` are not admitted
(uncheckable), and the format is `datetime`. A timeless date goes on a category axis with the `date`
format, written as is. **Where** ticks fall is the library's choice using the browser zone: each shows
workspace time correctly but may not be a round hour there.

**13. Two places without a formatter.** The screen-reader summary joins raw values (`value.join`), and a
data point tooltip uses the raw category as name. `spoken-values.ts` registers one stage before and one
after the summary's, between which each series hands over preformatted values, and wraps each series'
`formatTooltip` to change that name. In the summary ";" separates values: the comma is many languages'
decimal mark. **It assumes** ECharts 6.1.0, `package.json`'s exact version, keeps building both this
way; if another version changes it, `written-values.test.ts` goes red. The symptom would be an
unformatted value, not different data.

Infinity and `NaN` are not drawn: the library treats them as missing. The reason shows where it draws
something the function cannot write (a non-date category on a `date` axis).

**How it is checked.** `written-values.test.ts` draws samples, variants and cases with large figures and
dates, failing on any figure the formatter did not write, drawn or in the summary.
`exact-values.test.ts` compares handwritten texts against the real function. The `graficos` and
`graficos-telefono` walkthroughs record canvas text (`fillText`) with workspace `es` and screen `en`.

## What does not go through the function yet, and why

- **The ICU marks of the messages** (`{count, plural, one {# fila} other {# filas}}` and
  `{minutes, plural, …}`). The number is part of the sentence's grammar: next-intl picks the plural and
  writes the number in the screen language, the same the function would use. Extracting it would force
  manual plural selection everywhere. Those carrying a handwritten unit (`{ms} ms`, `{percent} %`, the
  age in seconds and `{megabytes, number} MB`) did move.
- **The results grid** shows values as received, deliberately (ADR 0029): it is the query builder's view
  and they must see what the source returned.
- **Loose numbers** the interface shows as is (a row count in a list): formatted nowhere.
- **The library gallery** (`apps/chart-gallery`) is not product (ADR 0142).

## For the tasks that follow

- **Task 8 and widgets:** format with `createFormatter` using workspace language, zone and currency, and
  `resolveFormat` over the shape result's columns. One function per column, not per cell. Reason texts
  come from `format.reasons`.
- **Chart widgets:** build options only from data plus one `valueFormat` per axis, series or scale (from
  `resolveFormat` on the column), and pass `Chart` its option; the app already supplies workspace
  values. Timeless dates go on a category axis with `date`.
- A pie or funnel label showing value or percent besides name cannot be requested yet: it would be a new
  declarative layer key, not a template.
- A library component writing values registered later (slider zoom, mark components, piecewise scale)
  arrives with its hook in `value-format.ts` and its case in `written-values.test.ts`.
- If round workspace-hour ticks are wanted, the layer must compute them.
- **The widget contract:** if options store a `FormatOverride`, their schema uses the exported lists
  (`VALUE_FORMAT_KINDS`, `DATE_STYLES`, `TIME_STYLES`, `DURATION_UNITS`) and carries the type's version
  and conversion (ADR 0157).
- Datasets have no `duration` column format. Declaring it needs `dataset-definition` version 3, with its
  conversion.
- No per-widget "change currency": relabeling an amount without converting would falsify it. Columns
  store no currency; today it is the workspace's.
- A fixed-offset zone or extended language tag (`-u-nu-latn`) goes to `Intl` as is.

## Note of 2026-11-26 (F2 task 9)

Moves three things without changing the function: `format.ts` has no runtime imports and loads alone as
`@mixto/core/format`; `tolerantFormatter` (point 3) lives there, not in the app's `lib/format.ts`, so
widgets can use it; and `ChartFormatProvider` (point 9) is in
`components/charts/chart-format-provider.tsx`. Widgets receive workspace language, zone, currency and
week start as data. See [ADR 0166](0166-the-page-viewer.md).

## Note of 26-Nov-2026: version 3 already exists (ADR 0176)

The range column took `dataset-definition` version 3. A per-column `duration` format goes in version 4,
with its conversion from 3.

## Note of 26-Nov-2026

Point 12's last sentence no longer holds, and "For the tasks that follow"'s round-hour ticks are done:
the layer computes **where** time-axis ticks fall in the workspace zone, and `Formatter` states which
(`timeZone`). The layer's input (point 9) adds week start, and options cannot fix ticks with
`customValues`. `useUTC`, which options still cannot write (point 11), is now used by the layer. See
[ADR 0169](0169-time-axis-marks-in-the-workspace-zone.md).

## Note of 27-Nov-2026: without exceptions for zone arithmetic (ADR 0187)

Deleted: the exceptions for `query`'s and history cleanup's zone arithmetic, zone validation, and server
and browser zones. Those files read with `zoneClock`, `isKnownTimeZone` and `deviceTimeZone` of
`@mixto/core`, and `zone-clock.ts` is the only file besides `format.ts` using `Intl.DateTimeFormat`. The
workspace form keeps its exception only for `Intl.DisplayNames`. A separate rule,
`scripts/check-zone-reader.mjs`, goes red on any `DateTimeFormat` outside the reader and `format.ts`.
