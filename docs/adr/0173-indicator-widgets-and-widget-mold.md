# 0173. The indicator widgets and the mold for adding a widget

Phase and task: F2 · 12

Date: 2026-11-26. Status: accepted, reviewed. F2 task 12 (N3). It touches no sensitive
paths (`packages/widget-*/src/` is not in `docs/templates/sensitive-routes.md`; the change is
new in `packages/`, in `apps/web/messages/` and in `apps/web/e2e/`). It depends on task 9 (ADR 0166).

## What was missing

The contract (0157) and the viewer (0166) existed, but no real widget. This task brings the
first three, those of indicators of the first batch of the catalog: **indicator card**,
**indicator row** and **gauge against target**. They are besides the mold: the widgets of tasks
13 to 18 copy how the package is built, how it is designed and what is left editable. The recipe and the
design rules are at the end, in "For the tasks that follow".

## Decision

### 1. Three packages, one type each (proposed names)

| Package                      | Type         | What it draws                                                                                    |
| ---------------------------- | ------------ | ------------------------------------------------------------------------------------------------ |
| `packages/widget-kpi-card`   | `kpi-card`   | A figure, its variation against another measure, how much it has of its target and a mini chart. |
| `packages/widget-kpi-row`    | `kpi-row`    | Up to 6 indicators side by side, each with its name, its figure and its variation.               |
| `packages/widget-goal-gauge` | `goal-gauge` | A half circle that fills up to the value over its target, with the percentage inside.            |

A widget does not depend on another (rule of `check-deps`, ADR 0166), so what the three share
is **copied** and a test compares the copies (point 9).

### 2. What data they ask for (slots)

| Type         | Slots                                                                                  | Additional shape                                         |
| ------------ | -------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `kpi-card`   | `value` (1 measure), `against` (0 to 1 measure), `goal` (0 to 1 measure)               | `trend` (optional): `axis` (date) and `values` (measure) |
| `kpi-row`    | `values` (1 to 6 measures), `against` (0 to 6 measures, in the same order as `values`) | —                                                        |
| `goal-gauge` | `value` (1 measure), `goal` (0 to 1 measure)                                           | —                                                        |

All read the **first row** of the result: they are single-value indicators.

### 3. The design: the Tinta mockup rules (ADRs 0146 and 0149)

The bar is the page of the approved mockup (`docs/brand/mockup/tinta.html`, `pagina` view) and
its values (`docs/brand/mockup/values.md`). What was taken from there, and with which theme class:

- **The figure** (`figure.tsx`): step `display` (40/44) from tablet and `displaySmall` (32/36) on
  phone, in weight `figure` (300). Its **unit** (what the format function writes after the
  last digit: `M`, `%`, the currency that goes behind) goes in `subtitle`, weight `regular`, stuck to the
  figure. The text is still that of the format function, whole: only its tail is given another size.
  A value that could not be written ("Sin valor") does not go as a figure: it goes in `subtitle`, muted.
- **The variation** (`delta.tsx`): an arrow and the percentage in weight `emphasis`, in the color of its
  tone (`success`, `danger`, or `foreground` if there is no good or bad), **without a box**; beside it, in
  muted `caption`, what it is compared against ("vs 176.940"). What going up is and which tone falls to it is
  decided by `deltaDirection` and `deltaTone` of `@mixto/ui`, the same ones of its badge. The
  `DeltaBadge` badge (a pill with a border) **is not used**: the mockup draws the variation as text.
- **The mini chart**: a line of 1 px (`--mx-border-thin`) in `mutedForeground` and an end point of
  5 px of diameter in the accent color (`chart1` by default), without area. The mockup says 1.25 px;
  the theme only has 1 and 2, and 1 was used.
- **The row**: like the indicator strip of the mockup: the name in muted `body`, the figure,
  the variation, and **a line of 1 px in `border` between an indicator and the next**. If they do not fit
  side by side they break into lines (columns of at least 10 rem, the measure of the mockup) and the
  line stays only between those that share a line.
- **The gauge** is not in the mockup. It was designed with its same rules: the background of the arc is a
  line of 2 px (`--mx-border-thick`) in `border`; the progress, a stroke of 5 px (`--spacing`) in the
  accent color, which moves to `success` when the target is met; **the percentage met goes
  inside the arc**, as a figure, and below, in `caption`, the value (in `emphasis`) and its target
  ("35,6 M de 47,5 M"). The figure inside follows the cell width (`title`, `displaySmall` or
  `display`) so as to always fit inside the drawing.
- **Nothing floats.** The content goes stuck at the top, in the order it is read, without spreading over the
  height. If the cell is taller, the mini chart grows (up to 100 px) and the rest stays blank
  below; the gauge, which is a symmetric drawing, goes centered.
- **The recommended size is the one that fills the cell.** A row of the grid measures 100 px in the factory
  theme (`GRID_ROW_STEPS` = 20 in `apps/web/src/lib/viewer/grid-css.ts`, through the space
  unit of 0.3125 rem of the theme). The card and the gauge recommend **2 rows of height** and 3
  columns on desktop, 4 on tablet and 6 on phone (two by two, like the mockup). The row
  recommends the 12 columns and **1 row of height**: the height of a cell is a minimum (0166) and the
  cell grows to its content, which in the row depends on how many indicators it brings and on into
  how many lines they break; that way there is never a gap below. Before, the three recommended 3 and 4
  rows and the content was left spread out in an empty cell.

The two measures that do not come out of the theme are of layout, not of look: the minimum width of a
column of the row (`10rem`, that of the mockup) and from which cell width the gauge
figure grows (`10rem` and `@3xs`). There is no color, font size, weight or thickness written by hand
(`rules.test.ts` of each package rejects colors).

### 4. The form of the value, from the factory

Every number is written by the single format function (ADR 0164), with the language, the currency and the zone
of the workspace. On top of the setting of the dataset column, the widget decides:

- **Abbreviated: only from a million** (`abbreviate: "auto"`, `ABBREVIATE_FROM` in `numbers.ts`).
  `48.200.000` is written `48,2 M`; `182.430` is written whole. Below a million the number
  fits in the narrowest card and reads better whole (`182,4 mil` is longer and says less). The
  comparison value and the target follow the same rule, each by its size.
- **Decimals: those of the column** (`decimals: null`) when the value goes whole. Abbreviated, those of
  the column do not count (they belong to the unit, not to the million): at most one, rule of the
  format function. Whoever wants something else fixes it in the option, and that one does count abbreviated (see
  "Changes from the review").
- **Every percentage the widget computes carries one fixed decimal**: the variation (`+6,2 %`), the
  progress of the target (`101,5 %`) and the gauge figure (`74,9 %`). With zero decimals, a 99.6%
  would read "100 %" without having arrived.
- **Between two percentages, the variation goes in points** (`−0,6 pp`), not as a percentage of a
  percentage: from 24.4% to 23.8% "it went down 2.5%" reads as if the rate were another. It holds when the
  column has a percentage form or the `format` option asks for it.
- In Spanish, `1000` goes without a dot and `10.000` with one: it is the grouping rule of the language in
  `Intl` (`node -p "new Intl.NumberFormat('es').format(1000) + ' ' + new Intl.NumberFormat('es').format(10000)"`
  gives `1000 10.000`), not a number that skipped the format function.

### 5. What the person can edit (options)

The properties panel of F3 is built from the option schema alone, so **what a
reasonable person would want to change is an option**, with a factory value that already looks good. A
color is chosen **within the palette of the theme** (`chart1` to `chart6`), never free.

**Card (`kpi-card`)**

| Option       | Values                                  | Default  | Why that value                                                 |
| ------------ | --------------------------------------- | -------- | -------------------------------------------------------------- |
| `format`     | `auto`, `number`, `percent`, `currency` | `auto`   | The form was already chosen once, in the dataset column.       |
| `decimals`   | 0 to 10, or empty                       | empty    | The same: those of the column.                                 |
| `abbreviate` | `auto`, `always`, `never`               | `auto`   | Point 4: abbreviates only what does not fit whole.             |
| `goodWhen`   | `up`, `down`, `neither`                 | `up`     | Most indicators improve on going up.                           |
| `showChange` | yes / no                                | yes      | If the page brings something to compare with, it is to see it. |
| `showGoal`   | yes / no                                | yes      | Likewise.                                                      |
| `showTrend`  | yes / no                                | yes      | Likewise.                                                      |
| `accent`     | `chart1` to `chart6`                    | `chart1` | It is the color of "the current series" in Tinta charts.       |

**Row (`kpi-row`)**

| Option                  | Values                                  | Default | Why that value                                                    |
| ----------------------- | --------------------------------------- | ------- | ----------------------------------------------------------------- |
| `indicators[].label`    | text of up to 60 letters                | empty   | Empty leaves the name of the column (which is an identifier).     |
| `indicators[].goodWhen` | `up`, `down`, `neither`                 | `up`    | It goes per indicator: in one same row sales and returns coexist. |
| `indicators[].format`   | `auto`, `number`, `percent`, `currency` | `auto`  | As in the card.                                                   |
| `indicators[].decimals` | 0 to 10, or empty                       | empty   | As in the card.                                                   |
| `abbreviate`            | `auto`, `always`, `never`               | `auto`  | A single rule for the row: they are compared with each other.     |
| `showChange`            | yes / no                                | yes     | As in the card.                                                   |
| `dividers`              | yes / no                                | yes     | The line between indicators is that of the mockup.                |

`indicators` goes in the order of the `values` slot, up to 6. An indicator without its setting uses the
factory ones.

**Gauge (`goal-gauge`)**

| Option             | Values                                  | Default  | Why that value                                                    |
| ------------------ | --------------------------------------- | -------- | ----------------------------------------------------------------- |
| `goal`             | a number, or empty                      | empty    | The target of the slot rules; this is the fallback one.           |
| `format`           | `auto`, `number`, `percent`, `currency` | `auto`   | As in the card (it holds for the value and the target below).     |
| `decimals`         | 0 to 10, or empty                       | empty    | As in the card.                                                   |
| `abbreviate`       | `auto`, `always`, `never`               | `auto`   | As in the card.                                                   |
| `showValue`        | yes / no                                | yes      | The percentage alone does not say how much is being talked about. |
| `accent`           | `chart1` to `chart6`                    | `chart1` | As in the card.                                                   |
| `highlightReached` | yes / no                                | yes      | Meeting the target is what the gauge is there to show.            |

What is **not** an option, and why: the font sizes, the weights and the thicknesses (they belong to the theme:
they are changed for all at once); the order of the parts (it is the hierarchy of the design); and the fixed
texts ("vs", "de la meta"), which belong to the language keys.

### 6. The variation is compared against another measure, not against a period (proposal)

The period comparison is task 7, which is not in main yet, and `WidgetData` does not bring it
(0166, point 3). So as not to invent its shape, the three declare `compare: false` and ask for the comparison
measure **as one more slot** (`against`). The component computes the variation:
`(value − base) / |base|`, or the difference in points between two percentages (point 4).

- **What is assumed:** that the base arrives in the same result. With a base `0`, null or that is not a
  number, the variation is not invented: "Sin comparación" is read and the value is shown all the same. A
  null value is written with the text of the format function, never as zero.
- **When task 7 arrives:** a `kpi-card` type version 2 with `compare: true`, and its conversion
  from 1 to 2 with a test. Version 1 stays as it is (the contract suite demands it).

### 7. The drawing does not use the chart layer (proposal)

The mini chart and the arc are SVG drawn by the component, with theme classes: no written color
and no `style` attribute, which the content policy blocks (0058). The chart layer
(0142) receives the theme through a context of the app (`ChartThemeProvider`) that a widget package cannot
import, and brings the whole library for two strokes without axes, legend or notice. The SVG follows
the theme without reloading, because the CSS variable changes and not the code. The drawings stretch to their
cell (`preserveAspectRatio="none"`) and their strokes keep the thickness (`vector-effect`); that is why the
end point of the mini chart is a stroke almost without length with a round cap and not a `<circle>`, which
would be deformed.

### 8. The texts, the states and accessibility

- **Texts.** A widget declares `next-intl` (the same version as the app) and uses
  `useTranslations("widgets.<tipo>")`. The keys are in `apps/web/messages/es.json` and `en.json`,
  under `widgets`: `widgets.shared` (what two or more use) and one per type. The names of the
  manifest and the labels of the options go, as the contract requires, in `{ es, en }` inside
  the definition. The widget tests read the **real** language files and fail if a
  key is missing.
- **States.** Loading, no data, error, no permission, incomplete and outdated are put by the viewer with
  the D5 catalog (0166, point 5). The component only receives data that is usable. What does fall to it:
  a value that cannot be written and the lack of a target (the gauge leaves the arc empty with the
  value inside and says "Falta una meta mayor que cero.").
- **Accessibility.** The direction of the variation goes with words (hidden from sight), not only with
  color and arrow. The mini chart is an image with a description generated from its data and brings its
  **table** of values, hidden from sight. The gauge brings a `<meter>` with a name and the percentage;
  the arc and the figure inside are only for the eyes. The row is a definition list.

### 9. Caps and what is repeated

- **Points of the mini chart: 366** (`MAX_TREND_POINTS`, `spark.ts`). With more, the last 366 remain,
  and the drawing and the table say the same.
- **Indicators of the row: 6** (`MAX_INDICATORS`). More does not pass the check of the page: the
  contract rejects the slot, and the schema, a longer list of settings.
- The mini chart is sorted by date only if **all** the dates can be read; if one cannot, the
  order of the shape stays.

**What is copied and a test compares:** `choices.ts` (the lists of the options and their
reading), `numbers.ts` (reading of numbers, slots and format) and `figure.tsx` (the figure) are
identical in the three packages; `delta.tsx` (the variation), in the card and the row; `spark.ts`,
only in the card. `packages/widget-kpi-card/src/copies.test.ts` walks `packages/widget-*` and
compares each copy with that of the card.

## What is assumed, and what happens if it fails

- **That the numbers arrive as the shape engine delivers them** (a decimal figure arrives as
  text). `toNumber` accepts a number or a text with the form of a number and nothing else; anything else is not
  converted and the variation and the progress are left without a datum. Nothing is lost or corrupted.
- **That `Number` is enough for a ratio.** The value shown is written by the format function from
  the datum as it arrived; only the variation, the progress and the decision to abbreviate use `Number`. A
  figure of more than 15 significant digits gives an approximate ratio, never a different
  value shown.
- **That the unit goes after the last digit.** If a language writes it before (`$48.2M` brings the
  `M` behind and the `$` in front), what is in front stays at the size of the figure. The text is the same.
- **That the viewer delivers `options` already validated** (0166). Even so `readOptions` falls back to the factory
  value on anything odd. `options.test.ts` compares the reading with the schema.
- **That the first row is the indicator.** If the shape returns several, the others are not drawn.

## How it is checked

- `pnpm turbo run test --filter=@mixto/widget-kpi-card --filter=@mixto/widget-kpi-row --filter=@mixto/widget-goal-gauge`:
  the contract suite (`widget.test.ts`, with the frozen copy of each version), the component in
  Spanish and in English with the real language files, the options and the code rules.
- `apps/web/e2e/indicadores.spec.ts` and `indicadores-telefono.spec.ts`: a published page with the
  three types and another with each type loading, without data and with an error, on desktop (1280 px) and on
  phone (390 px), in es and in en. They also measure that the cell is not taller than its content and
  that the gauge figure fits in its arc. Since the data route (task 8) is not there, the browser
  replaces it as in `visor.spec.ts`.
- `scripts/create-widget.test.mjs` (0166): adding a widget only changes its folder and
  `pnpm-lock.yaml`.
- The screenshots of the four cases, next to the mockup: `docs/brand/widgets/indicadores/`.

## For the tasks that follow

### Design rules for every widget (13 to 18)

1. **The bar is the Tinta mockup.** Before writing, open `docs/brand/mockup/tinta.html` and read
   `values.md`. What the widget draws has to look at least this good next to it.
2. **Design for the recommended size and declare the one that fills the cell.** A row of the grid
   is 100 px, and from the cell its padding and its title must be subtracted. The height is a minimum: the
   cell grows with its content, it never shrinks. If your content measures less than your
   recommended height, lower the recommended one: do not spread the content with `justify-between`. What
   is left over, let the part that gains with more height take it (the drawing).
3. **Stuck at the top, in reading order.** The root of the component is
   `flex min-h-0 min-w-0 flex-1 flex-col`. Only a symmetric drawing (a gauge) goes centered.
4. **Hierarchy with the scale of the theme:** the figure, in `display`/`displaySmall` and weight `figure`; the
   name of a part, in muted `body`; the secondary, in muted `caption`; what matters
   within the secondary, in `emphasis`. Use `Figure` (copy it) for every highlighted figure.
5. **Color with meaning, not as ornament.** `success` and `danger` only for good and bad; the data,
   in the chart palette (`chart1`…); the support lines, in `border` and `mutedForeground`.
6. **Theme thicknesses:** 1 px (`stroke-(length:--mx-border-thin)`), 2 px (`--mx-border-thick`) or
   the space unit (`--spacing`, 5 px). If you need another, do not write it: ask for it.
7. **A stretching SVG does not give its cell height.** It goes inside a box with absolute position
   (`absolute inset-0.5` and the SVG `size-full`); if not, it asks to be square and stretches the row.
8. **What breaks into lines, let it break by itself** (`grid-cols-[repeat(auto-fit,minmax(…))]`),
   and test it at 390 px with `sinDesbordeHorizontal`.
9. **Capture the four cases** (light and dark, desktop and phone), in es and en, and the states,
   and look at them next to the mockup before taking anything as ready. The temporary walk with which
   these were taken is described in `docs/brand/widgets/indicadores/README.md`.

### Option rules for every widget

- Everything a person would want to change is an option with a factory value: form and decimals,
  which parts are shown, what is "good", and the color **within the palette of the theme**
  (`ACCENTS` in `choices.ts`: never a free color).
- The closed lists live in `choices.ts` and are used by the schema (`index.ts`) and the reading of the
  browser (`options.ts`); `options.test.ts` compares the two.
- Each option carries its label in `optionLabels` and each value of a closed list, in
  `valueLabels`. Inside a list of objects the path is `lista.*.clave`
  (`"indicators.*.goodWhen"`).
- In your ADR goes the table of options with the why of each factory value, like point 5.

### The recipe for adding a widget (copy `packages/widget-kpi-card`)

1. **Folder and package.** `packages/widget-<tipo>`, with `package.json` `@mixto/widget-<tipo>`
   (`exports`: `.` → `./src/index.ts`, `./client` → `./src/client.ts`; dependencies `@mixto/core`,
   `@mixto/widgets`, `next-intl`, `react`, `zod`, and `@mixto/ui` if it uses its pieces; never another
   widget or a connector), `tsconfig.json` equal to the card's, and `src/client.ts` with
   `"use client"` and `export const load = () => import("./component").then((m) => m.default)`.
   `.pnpmfile.cjs` adds it to the app by itself.
2. **The definition** (`src/index.ts`): `export const widget: WidgetDefinition` with the manifest
   (type equal to that of the folder, name and description in `{ es, en }`, category of the catalog),
   `versions[1]` with `size` per breakpoint (design rule 2), `data` (slots with role and
   types; `compare: false` while task 7 does not exist), `events`, `areas: null`, `options`
   (`z.strictObject`, each option with a factory value), `optionLabels` and `valueLabels`.
   `upgrades: {}` in version 1.
3. **The component** (`src/component.tsx`, default export, receives `WidgetViewProps`):
   `useTranslations("widgets.<tipoEnCamello>")` for every text; numbers and dates with
   `writers(format)` of `numbers.ts` (copy, without changes) and never with one of your own; colors only with
   theme classes; no `style` attribute; no own state (empty, loading, error: they belong to the
   viewer). Import types from `@mixto/widgets` with `import type` and values from `@mixto/core/format`,
   never the barrel of `@mixto/core` (it brings Zod to the browser).
4. **The texts.** A block of its own `widgets.<tipoEnCamello>` in `es.json` and `en.json`, with the
   same keys; what two or more widgets use goes in `widgets.shared`. Do not reorder that of others.
5. **The frozen copy.** Write `schemas/<tipo>.v1.json` with `writeMissingFrozen(widget,
   <carpeta schemas>)` of `@mixto/widgets/testing` (a disposable test that calls it; never by
   hand). While your type is not in main you can delete it and write it again; afterwards, changing
   a published version fails the suite: version 2 is added with its conversion (`upgrades[1]`).
6. **The package tests:** `widget.test.ts` (`checkWidgetContract` with a minimal example and a
   complete one per version), `component.test.tsx` (in es and in en, with the real language files
   and `onError` that notes; the workspace environment in `es` and the screen in `en`), `options.test.ts`
   and `rules.test.ts` (copy of the card's). Remove each guard and see that its test gives red.
7. **The lockfile.** `pnpm install`, never by hand. Outside your folder only
   `pnpm-lock.yaml`, your texts, your walks and your documents change.
8. **The walk.** `apps/web/e2e/<nombre>.spec.ts` and `<nombre>-telefono.spec.ts`: copy
   `indicadores.ts` (invented dataset, published page with the recommended sizes, another with the
   states, test data source) and `indicadores-comun.ts`. It is run with
   `~/.mixto/e2e-con-turno.sh <archivo>` on a build made with `MIXTO_BUILD_TEST_WIDGETS=1`.
9. **Use it like a person** with the `verify-mixto` skill and leave the evidence in the PR.

### What is left for whoever follows (ideas and open decisions, not defects)

- **The frame of the cell belongs to the viewer, and is not that of Tinta.** The mockup draws the blocks of a
  page **without a box** (`values.md`: top rule of 2 px, title in `heading` weight 500; between
  indicators, a line). The viewer (0166) puts each widget in a box with border and background, with the
  title in `bodyLarge` weight 600. The indicators were designed to look good inside that box
  and do not depend on it: if the viewer moves to the Tinta frame, there is no need to touch them. The indicator
  row is already, inside, the strip of the mockup.
- **The variation as text should be a piece of `@mixto/ui`.** Today `delta.tsx` lives copied in
  two widgets, with its own arrow, because `@mixto/ui` does not export `Icon` and its `DeltaBadge` is a
  pill. A variant without a box of `DeltaBadge` (or exporting `Icon`) replaces it; the table of
  task 13 is going to need it all the same.
- **The 1.25 px sparkline.** `values.md` approved it at 1.25; the theme has 1 and 2. If it is wanted
  exact, a thickness is missing in the theme.
- **Charts with axes (task 13 onwards).** They need the chart layer (0142), which asks for the
  theme through context. Before the first one, it has to be decided how the viewer delivers it to a widget.
- **Period comparison (task 7).** When it comes in, `kpi-card` and `kpi-row` move to version 2
  with `compare: true` (point 6).
- **The second batch of indicators** (bullet, highlighted number with text) was not done: the
  plan does not ask for it for this task.

## Changes from the review

Reviewed by: Opus 5.5, high (26-Nov-2026). Two failures in the numbers, both in what is shown; the
new tests fail without the fix (4 red: 2 in the card and 2 in the gauge).

1. **The abbreviation took the decimals of the column.**
   - **Before:** with `abbreviate: "auto"` (factory) and a column of 0 decimals (whole
     amounts, the common thing in currency), the abbreviated figure was rounded to the million: `1.500.000` read
     "2 M", `1.480.000 €` "1 M €" and `47.500.000 €` "48 M €". The gauge test took it as good
     ("36 M € de 48 M €", with a progress of 74.9%).
   - **Now:** `writers.value` (`numbers.ts`, in the three packages) abbreviates with `decimals: null`
     unless the person fixes the decimals in the option: `1,5 M`, `47,5 M €`. Whole, the figure
     keeps those of the column.
   - **Test:** «los decimales de la columna no redondean la cifra abreviada» in
     `widget-kpi-card/src/component.test.tsx`; in the gauge, "35,6 M € de 47,5 M €". Since
     `numbers.ts` is a copy tied by `copies.test.ts`, the card test looks after all three.
2. **Two values shown went through `Number`.** "What is assumed" says it never happens.
   - **Before:** the gauge wrote the target of the slot from `toNumber(meta)`, and the summary of the
     mini chart, its minimum and its maximum from `Math.min`/`Math.max`. With `9007199254740993` (2^53 + 1)
     `9.007.199.254.740.992` was read.
   - **Now:** the target of the slot is written from the datum as it arrived, and the summary takes the
     lowest and the highest point (`extremes` in `spark.ts`) and writes its raw value.
   - **Test:** «la meta de la ranura se escribe como llegó» (gauge) and «los valores de más de 15
     dígitos se escriben como llegaron, también en el minigráfico» (card).

## Note of 27-Nov-2026: the common pieces are no longer copied (ADR 0184)

What this ADR says to copy (`choices.ts`, `numbers.ts`, `figure.tsx`, `delta.tsx`, `spark.ts`) now lives
in a package, `@mixto/widgets-kit`, which the widgets declare and import; `copies.test.ts` was
deleted. `rules.test.ts` is not copied either: its rules live only in the piece and look at each widget.
Where it says here "copy it" or "copy, without changes", the section "What
a new widget takes from the common piece" of ADR 0184 holds. The same fix changed three behaviors of this ADR: the arrow and the
color of the variation come out of the number as it is written (0.0% is "no change"), a progress that did not
reach the target is never written "100,0 %", and the variation carries a tone word in sight
("mejor", "peor"). The name of an indicator of the row is no longer cut: it breaks into lines.

## Note of 27-Nov-2026: the thicknesses and the layout measures come out of the theme (ADR 0186)

What point 3 says about the sparkline ("the mockup says 1.25 px; the theme only has 1 and 2, and
1 was used") and about the two layout measures that "do not come out of the theme" no longer holds. The sparkline goes at 1.25 px
(`--mx-stroke-spark`); the column of the row, with `--mx-layout-column-min`; the gauge figure
grows with `@cell-sm:` and `@cell-md:`. The sentence "there is no thickness written by hand" was not true: the line
between indicators was `w-px` and the variation arrow, `stroke-2`. Now they are
`w-(--mx-border-thin)` and `--mx-stroke-icon`. `apps/web/src/lib/theme-tailwind.test.ts` compiles the
classes of every widget and rejects a written length, a variable that is not of the theme, a stroke
thickness that is not a variable or a container breakpoint that is not of the cell. Design
rule 6 ("Theme thicknesses") adds `--mx-stroke-spark` and `--mx-stroke-icon`; the open
idea "The 1.25 px sparkline" is done.

## Note of 27-Nov-2026: a widget can now draw with the chart layer (ADR 0194)

The decision "What is left for whoever follows" left open ("Charts with axes") is taken: the
theme arrives through context from `@mixto/widgets-kit`, and a widget draws with `WidgetChart`
(`@mixto/widgets-kit/chart`) and its legend with `ChartLegend`. The recipe for a widget with a chart is
in "For the tasks that follow" of [ADR 0194](0194-charts-inside-a-widget.md).
