# 0146. Mockup of the look: two directions, a single source of values and measured contrast

Date: 2026-11-25. Status: replaced in part by [0149](0149-tinta-factory-theme.md). Reviewed. D2 of the brand
plan. It does not touch app code or sensitive paths: everything lives in `docs/brand/mockup/`.

Replaced part: the mockup is no longer mounted on the live theme (the `resolveTheme` of point 2, the assumption
that the "today" is that of main and the note), but on the frozen snapshot `antes-de-tinta.json`; the theme
schema is still that of the app.

## What was decided

1. **Two directions that differ in structure and hierarchy, not only in color.**
   - **Tinta**: a printed report. No brand color (`primary` is the ink of the text), warm grays, radius 2,
     comfortable density with spacing unit 5. The typeface makes the hierarchy: large light-weight figures,
     titles that read as sentences, a thick line over each block. No cards: thin lines. Side menu in text;
     chart without a legend, with the label at the end of each line.
   - **Señal**: an instrument dashboard. A teal brand color only for action, focus and selection; cold grays;
     radius 10; compact density. Icon rail plus section panel, data in cards with a border, labels in capitals,
     variation badges, chart with grid, area, stepped target, legend and notice; table with alternating rows and
     a target bar.
   - Both use the same zones of the factory shell, the same invented data (`datos.js`) and the same treatment of
     the analyst (own surface, round corners, soft shadow, mark and status), which was already decided on
     17-Nov-2026.
2. **A single source of values.** `direcciones.ts` has, per direction, the differences of theme v2 (the tokens
   that already exist, ADR 0141), what it asks of the code's scales and what the schema does not have.
   `comprobar.ts` validates it with the app's `themeTokensV2Schema`, combines it with the app's `resolveTheme`
   and generates `temas.js` (what the HTML files load) and `values.md` (the "today → proposal" list for the
   factory theme). With `--comprobar` it fails if what was generated got old.
3. **Contrast is measured twice, with the app's rule (ADR 0050, 4.5).** Once over the tokens: the pairs are
   read from `TEXT_BACKGROUND_PAIRS` in `packages/core/src/theme.test.ts` (not from a copy) plus those the
   mockup also uses. Again over what is drawn: `capturar.mts` opens each screen in Chromium and measures each
   visible text against its real background, and goes red on a translucent background or an opacity, instead of
   guessing.
4. **No file of the mockup writes a color.** `comprobar.ts` goes red on a hexadecimal, `rgb()`, `oklch()` or
   other literal in the HTML and JS; everything comes out of the `--mx-*` variables, with the same name the app
   gives them (`chart1` → `--mx-chart-1`).
5. **Standalone HTML, without a server.** They open with `file://`. The Outfit typeface goes in
   `letra/Outfit-variable.woff2` with its license, downloaded from the project's official repository
   (`Outfitio/Outfit-Fonts`, commit `902773808eb372f70fb34e8946dd1ffe604efc79`, SHA-256
   `d7340c446921781adfcf7c8fbffab32867904caa14cf6170533f5a58e2051e1b`; `OFL.txt`
   `c676351bf8576b9aba743cd5eaa8c0e7ee0d51f805d720447b4df4ddb6a2e416`). The logo goes copied in `logo.js`, with
   `currentColor`, so as not to depend on `docs/brand/logo/`, which another change is changing. `capturar.mts`
   goes red if a screen asks for something outside the folder.
6. **Charts drawn in SVG, not with ECharts.** That way the folder weighs little and does not copy the whole
   library into `docs/`. Each treatment (grid, area, step, end label, notice) is an option ECharts has; the
   layer over the library sets it when it is chosen.

**Choice:** the review of the PR made it (the team's decision, comment in another change). See "Chosen
direction".

## Chosen direction: Tinta, with changes

The review (Opus 5.5, high effort, 25-Nov-2026) chooses **Tinta**. It was chosen with the rules, not with
taste. Señal fails two rules and a decision of the team. Tinta has costs, but they are paid within schema v2.

**Against the rules of the internal log:**

- **Rule 3: the data rules and the shell is quiet.**
  - In Tinta, no color of the shell competes with the data. `primary` is the ink of the text, and color is left
    for series, variations and notices.
  - In Señal, `chart1` is the same teal as `primary`, in light and in dark. The main series has the color of the
    button, of the chosen menu, of the avatar, of the question bubble and of the counters. The color of the data
    cannot be told apart from the color of action.
- **Rule 4: a single system.**
  - Tinta asks for no new token.
  - Señal would look better with `navigation` and `navigationForeground`, which would be version 3 of the
    theme.
- **Rule 7: light, dark and accessible.**
  - Both pass contrast in both modes.
  - At 150 % text size, on phone, neither of the two overflows in width.
  - At 200 % both failed: Tinta overflowed in width and Señal cuts figures. Tinta is fixed by a grid change,
    which the review made. See "Changes from the review", point 4.
- **Rule 8: small screen first.**
  - Both give 44 to everything touched on phone. The difference is from 768 px, where a tablet is also touch
    (rule 9).
  - Tinta is comfortable: its menu, its buttons and the top bar measure 44. Two lower pieces remain: the
    filters (40, `controlHeight`) and the analyst's suggestions (36).
  - Señal is compact: it has to force 44 on phone, and from 768 px it leaves most controls between 28 and 36.
- **Rule 12: nothing that looks like another analytics product.**
  - Señal looks like the generic dashboard of any analytics product: icon rail, section panel, cards in a grid
    of 12, labels in capitals and badges.
  - Tinta reads like a report. It looks like none.

**Against the team's decisions:**

- **The logo goes in black or white, without brand color.** Tinta has no brand color either. Señal would add
  one the logo does not have, and that is a brand decision that does not belong to a factory theme (rules 2 and
  13).
- **The Outfit typeface.** Both use it. Tinta also asks for weight 300 for the large figure. Outfit brings it
  in the variable file, without another file.
- **Density (answer 6 of the internal log).** Tinta is comfortable, so the answer does not change: comfortable
  from the factory and compact per user. The compact one takes the measures of `componentSizes` (`compact`),
  with the same spacing unit 5. **The compact one is not drawn in the mockup.** Señal would have changed the
  answer.

**Against what F2 builds on top** (widgets, tables, series, the chart layer of ADR 0141):

- Tinta fits in schema v2 without new tokens.
- Its requests are scales of the code: two text steps, weight 300 and a fixed `panel` radius. The task that
  moves the theme to the app adds them to `theme-scales.ts`.
- Its chart treatments are ECharts options: end label (`endLabel`), dashed line and horizontal grid.

**What Tinta costs, and how it is paid:**

- **The fixed radius of 16 of the analyst and of the sheets does not follow the theme (rule 5).** A customer who
  changes `radius` does not move it. It is accepted because the treatment of the analyst was already decided on
  17-Nov (round corners in all directions). With the base radius of 2, that treatment cannot be achieved any
  other way.
- **A widget without a box has no border in the grid of task 25.** It is delimited with the 2 px rule over the
  block and the line between indicators. In the builder's edit mode, the editor puts the border, not the widget.
- **Two strokes use tokens that are not of the series palette.**
  - The comparison series goes in `chartAxisLabel`.
  - The sparkline goes in `mutedForeground`.
  - They are theme colors, not loose values. The chart layer needs an option "comparison series in neutral".
    That is not a new token.
- **The end label does not work with many series.**
  - With more than 4 series, legend on top.
  - This is a proposal of the review and is not drawn.

**The final list for the factory theme** is the «Tinta (chosen)» section of
[`values.md`](../brand/mockup/values.md), generated from `direcciones.ts`. That section is the list; what
follows is only a summary and tokens are missing from it (for example `ring`, `shadow` and the dark ones that
are not named):

- **Theme v2 tokens (summary):**
  - light: `background #faf9f6`, `foreground #1d1b18`, `surface #f2f0ea`, `muted #e9e6de`,
    `mutedForeground #59544c`, `primary #1d1b18`, `accent #eeebe4`, `border #d9d4c9`, `danger #a3341f`,
    `warning #865700`, `success #2f6a3b`;
  - dark: `background #151412`, `foreground #ebe7de`, `surface #1d1c19`, `muted #282622`,
    `mutedForeground #aaa498`, `primary #ebe7de`, `border #38352f`, `danger #ec8b74`, `warning #d9aa4e`,
    `success #8dbd7e`;
  - the full chart palettes, in `values.md`;
  - `radius 2`, `spacingUnit 5`, `density comfortable`, `chartFontSize 12`.
- **Scales of the code:**
  - text steps `display` 40/44 and `displaySmall` 32/36;
  - weight 300;
  - `panel` radius 16;
  - table row of `tableRowHeight` + 12;
  - the shell on phone;
  - the treatment of the block, of the chart and of the sparkline.

## Changes from the review

1. **The pair reader no longer skips a pair without saying so.**
   - **Before:** `comprobar.ts` read `TEXT_BACKGROUND_PAIRS` with an expression that only recognized
     `["a", "b"]` on one line, and asked for at least 10. A new pair split across lines, or with a comment
     inside, was left out, and the check stayed green with 24 pairs.
   - **Now:** `pares.ts` reads it. It removes the comments, accepts the split pair and fails if something is
     left that it could not read as a pair (a `...OTROS`, a variable).
   - **Test:** `pares.test.ts` (`pnpm exec tsx --test docs/brand/mockup/pares.test.ts`). With the reader from
     before, 3 of its 5 tests fail. No gate runs it: it belongs to the mockup.
2. **The list of the chosen one says what it draws.** `values.md` said of Tinta something different from what
   it showed. The new check only looks after the text size. The measures (row, bars, suggestions) were noted by
   hand in `escalas`, and no test ties them.
   - **What was missing from the list:**
     - the title of 40, 32 and 28;
     - the figure of 32 on phone;
     - the row of 44;
     - the counter of 11 px;
     - the phone bar.
   - **What the list described badly:** the chart. It said "previous year dashed" and the dashed one is the
     target.
   - **The fix:**
     - `direcciones.ts` now has `pasosDeTexto`, which come out as `--mx-t-*` variables like those of the app,
       and `elegida`.
     - `tinta.html` uses only those variables.
     - `comprobar.ts` goes red on any `font-size` of the chosen one that does not come out of them. With the
       HTML from before, it gave 7 reds.
   - **What changed in the drawing:**
     - the title of an approval on phone goes from 28 to 32;
     - the counter of the phone bar goes from 11 to 12;
     - the line height of the titles goes from 1.1 to 36/44.
   - The captures were regenerated.
3. **`values.md` marks the chosen one.** The generator notes it at the top and in its section, and goes red if
   there is more than one.
4. **Text enlarged to 200 % on phone (rule 7): Tinta overflowed in width.**
   - **What happened:** with its own data and the root text at 200 %, the Tinta page overflowed by 86 px. The
     cause was the second column of indicators: the figure «182.430» in `displaySmall` does not fit in half a
     screen, and `1fr 1fr` does not go below the width of the content.
   - **Señal, to compare:** it does not overflow, but it cuts the figures of two indicators (22 and 12 px)
     without notice, because of the `overflow: hidden` of its card.
   - **At 150 %**, even with a figure of 10 characters, neither of the two fails.
   - **The fix in Tinta:** on phone, the indicator grid is `repeat(auto-fit, minmax(min(100%, 10rem), 1fr))`.
     With normal text two columns remain, as before. When two do not fit, it goes to one.
   - **The test:** `capturar.mts` enlarges the text to 200 % on each phone screen of the chosen one. It goes red
     if the page overflows in width or if something with hidden `overflow` cuts a text. Text with an ellipsis
     does not count as a cut: the filter summary cuts that way on purpose, also at 100 %, and it reads whole in
     its sheet. In the first run, before this exception, that summary gave the only red; the width already
     passed.
   - **What was not run:** the check was not run with the HTML from before. The red from before is the same
     measure (`scrollWidth − clientWidth` at 200 %), taken with a loose script over that HTML: 86 px.

## What is assumed, and what happens if it fails

- **That `TEXT_BACKGROUND_PAIRS` stays written as a list of literal pairs.** If it changes shape, `pares.ts`
  fails and says what it could not read (review); it does not go on with an incomplete list.
- **That the factory theme of main is the "today".** If another change or another task changes the factory one,
  the "today" column of `values.md` gets old and `--comprobar` says so; it is regenerated.
- **That Outfit draws figures of the same width** with `font-variant-numeric: tabular-nums`. It was checked by
  hand in Chromium measuring two rows of different figures; `capturar.mts` does not repeat it. If it failed, the
  number columns would be misaligned, without losing any data.
- **The typeface is there twice** when another change comes in: here and in the app. It is on purpose: the
  mockup is a document that is opened on its own. If one differs, only how the mockup looks changes.

## For the tasks that follow

- **Moving the chosen one to the app**: change `factoryColors` and `factorySettings` in
  `packages/core/src/theme.ts` to the values of `values.md`. The schema does not change. The snapshot of version
  1 is not touched.
- **Scales of the code each one asks for** (its own drawer in `values.md`): Tinta asks for two text steps,
  `display` (40/44) and `displaySmall` (32/36), weight 300 and a fixed radius of 16 for the analyst and the
  sheets, because its base radius of 2 would give 3 (full list after the review). Señal asks for a label of
  11/16 in capitals and that the touch height not go below 44 on phone even if the theme is compact (rule 9).
- **Señal's compact density changes answer 6** of the internal log (comfortable by default). If Señal is chosen,
  that is approved separately.
- **Señal would look better with its own background for the sidebar** (`navigation` and
  `navigationForeground`); without it, it uses `surface` with a border. Asking for it would be version 3 of the
  theme.
- **There is no rule of distinguishable palettes** in the app. The mockup measures, as a proposal, each series
  color and the focus ring against the background and the surface with threshold 3 (WCAG 1.4.11); it does not
  invent a figure for the distance between colors.
- **The veil under a sheet** uses `foreground` with opacity; there is no token for it. If the theme editor needs
  it, it would be another token of version 3.

## Note of 25-Nov-2026

Tinta is now the factory theme, with its scales. The «Today» column of `values.md` is compared with the theme of
the code, so `comprobar.ts --comprobar` asks to generate again. See
[ADR 0149](0149-tinta-factory-theme.md).
