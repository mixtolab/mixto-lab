# 0146. Mockup of the look: two directions, a single source of values and measured contrast

Phase and task: D2

Date: 2026-11-25. Status: replaced in part by [0149](0149-tinta-factory-theme.md). Reviewed. D2 of the
brand plan. No app code or sensitive paths: everything lives in `docs/brand/mockup/`.

Replaced part: the mockup no longer builds on the live theme (point 2's `resolveTheme`, the assumption
that "today" is main's, and the note) but on the frozen snapshot `antes-de-tinta.json`; the theme schema
is still the app's.

## What was decided

1. **Two directions that differ in structure and hierarchy, not only in color.**
   - **Tinta**: a printed report. No brand color (`primary` is the text ink), warm grays, radius 2,
     comfortable density with spacing unit 5. Typography carries the hierarchy: large light-weight
     figures, sentence-like titles, a thick rule over each block. No cards: thin rules. Text side menu;
     chart without legend, labels at line ends.
   - **Señal**: an instrument panel. A teal brand color only for action, focus and selection; cool
     grays; radius 10; compact density. Icon rail plus section panel, data in bordered cards, uppercase
     labels, variation badges, chart with grid, area, stepped target, legend and tooltip; striped table
     with a target bar.
   - Both use the factory shell's zones, the same invented data (`datos.js`) and the same analyst
     treatment (own surface, round corners, soft shadow, mark and status), decided on 17-Nov-2026.
2. **A single source of values.** `direcciones.ts` has, per direction, theme v2 differences (existing
   tokens, ADR 0141), what it needs from the code's scales and what the schema lacks. `comprobar.ts`
   validates it with the app's `themeTokensV2Schema`, combines it with the app's `resolveTheme` and
   generates `temas.js` (loaded by the HTML files) and `values.md` (the factory theme "today → proposal"
   list). With `--comprobar` it fails if the generated files are stale.
3. **Contrast is measured twice, with the app's rule (ADR 0050, 4.5).** First over tokens: pairs are
   read from `TEXT_BACKGROUND_PAIRS` in `packages/core/src/theme.test.ts` (not a copy), plus those the
   mockup also uses. Then over what is drawn: `capturar.mts` opens each screen in Chromium and measures
   each visible text against its actual background, going red on a translucent background or opacity
   rather than guessing.
4. **No file of the mockup writes a color.** `comprobar.ts` goes red on a hex, `rgb()`, `oklch()` or
   other literal in HTML and JS; everything comes from `--mx-*` variables, named as in the app (`chart1`
   → `--mx-chart-1`).
5. **Standalone HTML, without a server.** They open with `file://`. The Outfit typeface is in
   `letra/Outfit-variable.woff2` with its license, downloaded from the project's official repository
   (`Outfitio/Outfit-Fonts`, commit `902773808eb372f70fb34e8946dd1ffe604efc79`, SHA-256
   `d7340c446921781adfcf7c8fbffab32867904caa14cf6170533f5a58e2051e1b`; `OFL.txt`
   `c676351bf8576b9aba743cd5eaa8c0e7ee0d51f805d720447b4df4ddb6a2e416`). The logo is copied into
   `logo.js`, with `currentColor`, to avoid depending on `docs/brand/logo/`, which another change is
   editing. `capturar.mts` goes red if a screen requests something outside the folder.
6. **Charts drawn in SVG, not with ECharts.** So the folder stays small and does not copy the library
   into `docs/`. Each treatment (grid, area, step, end label, tooltip) is an existing ECharts option;
   the layer sets it once chosen.

**Choice:** made by the PR review (the team's decision, commented in another change). See "Chosen
direction".

## Chosen direction: Tinta, with changes

The review (Opus 5.5, high effort, 25-Nov-2026) chooses **Tinta**. Chosen by the rules, not taste. Señal
fails two rules and a team decision. Tinta has costs, payable within schema v2.

**Against the rules of the internal log:**

- **Rule 3: data rules and the shell stays quiet.**
  - In Tinta, no shell color competes with data. `primary` is the text ink; color is reserved for
    series, variations and notices.
  - In Señal, `chart1` is the same teal as `primary`, light and dark. The main series shares the color
    of buttons, selected menu, avatar, question bubble and counters. Data color cannot be told from
    action color.
- **Rule 4: a single system.**
  - Tinta needs no new token.
  - Señal would look better with `navigation` and `navigationForeground`, which would mean theme
    version 3.
- **Rule 7: light, dark and accessible.**
  - Both pass contrast in both modes.
  - At 150 % text size on phone, neither overflows horizontally.
  - At 200 % both failed: Tinta overflowed horizontally and Señal clips figures. A grid change fixes
    Tinta, made by the review. See "Changes from the review", point 4.
- **Rule 8: small screen first.**
  - Both give 44 to every touch target on phone. They differ from 768 px, where tablets are also touch
    (rule 9).
  - Tinta is comfortable: menu, buttons and top bar measure 44. Two smaller pieces remain: filters (40,
    `controlHeight`) and analyst suggestions (36).
  - Señal is compact: it must force 44 on phone, and from 768 px leaves most controls at 28 to 36.
- **Rule 12: nothing that looks like another analytics product.**
  - Señal looks like any analytics product's generic dashboard: icon rail, section panel, 12-column card
    grid, uppercase labels and badges.
  - Tinta reads like a report. It resembles none.

**Against the team's decisions:**

- **The logo is black or white, with no brand color.** Tinta has none either. Señal would add one the
  logo lacks, a brand decision that does not belong in a factory theme (rules 2 and 13).
- **The Outfit typeface.** Both use it. Tinta also needs weight 300 for the large figure; the variable
  file already has it.
- **Density (answer 6 of the internal log).** Tinta is comfortable, so the answer stands: comfortable by
  default, compact per user. Compact takes the `componentSizes` (`compact`) measures, with the same
  spacing unit 5. **The mockup does not draw compact.** Señal would have changed the answer.

**Against what F2 builds on top** (widgets, tables, series, the chart layer of ADR 0141):

- Tinta fits schema v2 with no new tokens.
- Its needs are code scales: two text steps, weight 300 and a fixed `panel` radius. The task moving the
  theme to the app adds them to `theme-scales.ts`.
- Its chart treatments are ECharts options: end label (`endLabel`), dashed line, horizontal grid.

**Tinta's costs, and how they are paid:**

- **The analyst's and sheets' fixed radius of 16 ignores the theme (rule 5).** A customer changing
  `radius` does not move it. Accepted because the analyst treatment was decided on 17-Nov (round corners
  in all directions). With base radius 2, there is no other way.
- **A boxless widget has no border in task 25's grid.** It is delimited by the 2 px rule over the block
  and lines between indicators. In the builder's edit mode, the editor draws the border, not the widget.
- **Two strokes use non-series-palette tokens.**
  - The comparison series goes in `chartAxisLabel`.
  - The sparkline goes in `mutedForeground`.
  - Theme colors, not literals. The chart layer needs a "neutral comparison series" option. Not a new
    token.
- **End labels fail with many series.**
  - With more than 4 series, legend on top.
  - A review proposal, not drawn.

**The final factory theme list** is the «Tinta (chosen)» section of
[`values.md`](../brand/mockup/values.md), generated from `direcciones.ts`. That section is
authoritative; what follows is a summary missing tokens (e.g. `ring`, `shadow` and unnamed dark ones):

- **Theme v2 tokens (summary):**
  - light: `background #faf9f6`, `foreground #1d1b18`, `surface #f2f0ea`, `muted #e9e6de`,
    `mutedForeground #59544c`, `primary #1d1b18`, `accent #eeebe4`, `border #d9d4c9`, `danger #a3341f`,
    `warning #865700`, `success #2f6a3b`;
  - dark: `background #151412`, `foreground #ebe7de`, `surface #1d1c19`, `muted #282622`,
    `mutedForeground #aaa498`, `primary #ebe7de`, `border #38352f`, `danger #ec8b74`, `warning #d9aa4e`,
    `success #8dbd7e`;
  - the full chart palettes, in `values.md`;
  - `radius 2`, `spacingUnit 5`, `density comfortable`, `chartFontSize 12`.
- **Code scales:**
  - text steps `display` 40/44 and `displaySmall` 32/36;
  - weight 300;
  - `panel` radius 16;
  - table row of `tableRowHeight` + 12;
  - the phone shell;
  - the block, chart and sparkline treatments.

## Changes from the review

1. **The pair reader no longer silently skips pairs.**
   - **Before:** `comprobar.ts` read `TEXT_BACKGROUND_PAIRS` with an expression recognizing only
     one-line `["a", "b"]`, requiring at least 10. A new pair split across lines, or with a comment
     inside, was dropped, and the check stayed green with 24 pairs.
   - **Now:** `pares.ts` reads it. It strips comments, accepts split pairs and fails on anything left it
     cannot read as a pair (a `...OTROS`, a variable).
   - **Test:** `pares.test.ts` (`pnpm exec tsx --test docs/brand/mockup/pares.test.ts`). With the old
     reader, 3 of its 5 tests fail. No gate runs it: it belongs to the mockup.
2. **The chosen one's list says what it draws.** `values.md` described Tinta differently from what it
   showed. The new check only covers text size. Measures (row, bars, suggestions) were written by hand
   in `escalas`, with no test tying them.
   - **Missing from the list:**
     - the title of 40, 32 and 28;
     - the figure of 32 on phone;
     - the row of 44;
     - the counter of 11 px;
     - the phone bar.
   - **Misdescribed:** the chart. It said "previous year dashed"; the dashed one is the target.
   - **The fix:**
     - `direcciones.ts` now has `pasosDeTexto`, emitted as `--mx-t-*` variables like the app's, and
       `elegida`.
     - `tinta.html` uses only those variables.
     - `comprobar.ts` goes red on any `font-size` of the chosen one not from them. With the old HTML, 7
       reds.
   - **Drawing changes:**
     - an approval title on phone goes from 28 to 32;
     - the phone bar counter goes from 11 to 12;
     - title line height goes from 1.1 to 36/44.
   - Captures were regenerated.
3. **`values.md` marks the chosen one.** The generator notes it at the top and in its section, and goes
   red if more than one.
4. **Text at 200 % on phone (rule 7): Tinta overflowed horizontally.**
   - **What happened:** with its own data and root text at 200 %, the Tinta page overflowed by 86 px.
     The cause was the second indicator column: «182.430» in `displaySmall` does not fit half a screen,
     and `1fr 1fr` cannot go below content width.
   - **Señal, for comparison:** no overflow, but it silently clips two indicators' figures (22 and 12
     px) due to its card's `overflow: hidden`.
   - **At 150 %**, even with a 10-character figure, neither fails.
   - **The fix in Tinta:** on phone, the indicator grid is
     `repeat(auto-fit, minmax(min(100%, 10rem), 1fr))`. With normal text, two columns as before; when
     two do not fit, one.
   - **The test:** `capturar.mts` enlarges text to 200 % on each phone screen of the chosen one. It goes
     red if the page overflows horizontally or hidden `overflow` clips text. Ellipsis does not count:
     the filter summary truncates on purpose, also at 100 %, and reads in full in its sheet. On the
     first run, before this exception, that summary was the only red; width already passed.
   - **Not run:** the check against the old HTML. The old red is the same measure
     (`scrollWidth − clientWidth` at 200 %), taken with an ad hoc script on that HTML: 86 px.

## What is assumed, and what happens if it fails

- **That `TEXT_BACKGROUND_PAIRS` stays a list of literal pairs.** If its shape changes, `pares.ts` fails
  saying what it could not read (review), never continuing with an incomplete list.
- **That main's factory theme is "today".** If another change or task alters it, `values.md`'s "today"
  column goes stale, `--comprobar` says so, and it is regenerated.
- **That Outfit draws figures of the same width** with `font-variant-numeric: tabular-nums`. Checked by
  hand in Chromium measuring two rows of different figures; `capturar.mts` does not repeat it. If it
  failed, number columns would misalign, losing no data.
- **The typeface exists twice** once another change lands: here and in the app. Deliberate: the mockup
  is a standalone document. A difference only changes how the mockup looks.

## For the tasks that follow

- **Moving the chosen one to the app**: set `factoryColors` and `factorySettings` in
  `packages/core/src/theme.ts` to `values.md`'s values. Schema unchanged; version 1 snapshot untouched.
- **Code scales each needs** (own section in `values.md`): Tinta needs two text steps, `display` (40/44)
  and `displaySmall` (32/36), weight 300 and a fixed radius 16 for analyst and sheets, since base radius
  2 would give 3 (full list after review). Señal needs an 11/16 uppercase label and a touch height not
  below 44 on phone even if compact (rule 9).
- **Señal's compact density changes internal log answer 6** (comfortable by default). Choosing Señal
  would need separate approval.
- **Señal would look better with its own background for the sidebar** (`navigation` and
  `navigationForeground`); without it, it uses `surface` with a border. Adding it would be theme
  version 3.
- **There is no rule of distinguishable palettes** in the app. The mockup measures, as a proposal, each
  series color and the focus ring against background and surface at threshold 3 (WCAG 1.4.11); it
  invents no color-distance figure.
- **The veil under a sheet** uses `foreground` with opacity; no token exists. If the theme editor needs
  one, it would be another version 3 token.

## Note of 25-Nov-2026

Tinta is now the factory theme, with its scales. `values.md`'s «Today» column is compared against the
code's theme, so `comprobar.ts --comprobar` asks to regenerate. See [ADR
0149](0149-tinta-factory-theme.md).
