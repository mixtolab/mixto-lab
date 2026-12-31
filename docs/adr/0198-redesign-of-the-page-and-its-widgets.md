# 0198. Redesign of the page and its widgets: a new base for the design system

Phase and task: -

Date: 2026-11-28. Status: accepted, approved by the team on 28-Nov-2026. It touches no
app code: the base is in `docs/brand/rediseno/` and is applied in separate tasks.

## What was happening

The team looks at the test page and the widgets on the way and sees them as square, with gaps and
with a 90s air. The diagnosis, with screenshots of the app, is in
the internal record. In short: the box
with a border of the viewer (ADR 0166), the 2 px radius, the fixed row height of the grid, the charts
with what the library brings out of the box, the table inside a box inside a box, the controls as
widgets and little type hierarchy.

The first version of this ADR proposed "the plate": fixing the frame and the charts while keeping
the palette, the type and the thin figure of Tinta (ADR 0146, 0149). The team saw it on 28-Nov-2026 and
discarded it. What it asked for, in its words:

> "All the visual pieces have to be built through your artifacts, through
> how you build tables, how you build your charts, with your layouts, your type.
> […] Start it from zero and do it well from zero, and that is going to be our design system
> from here on. Start with solid pieces. And this implies changing […] the odd gray background that is
> behind."

That is: it is not a matter of retouching Tinta. It starts from zero and what comes out is the base of the design
system.

## Decision

### 1. How design is done from here on

Each new visual piece is first drawn as a Claude artifact, on a canvas, and the team
approves it there. What is approved is kept in the repo as standalone HTML (without dependencies, it opens with a
double click) with its screenshots, and only then is it turned into code in a separate task. The repo is the
record; the canvas is where drawing happens.

### 2. The base

A new base, made from zero, which replaces Tinta as the factory theme when it is applied. It is seen
in three pieces:

| Piece                                                                              | File              | Screenshots                                    |
| ---------------------------------------------------------------------------------- | ----------------- | ---------------------------------------------- |
| The system: color, type, measures, controls, the piece and the rules of the charts | `sistema.html`    | `capturas/sistema-claro.png`, `-oscuro.png`    |
| Reference page, desktop (1440 px)                                                  | `escritorio.html` | `capturas/escritorio-claro.png`, `-oscuro.png` |
| Reference page, phone (390 px)                                                     | `telefono.html`   | `capturas/telefono-claro.png`, `-oscuro.png`   |

The names below are those of the base. Which token of the saved theme each one corresponds to is
resolved on applying it (see "How it is applied").

### Color

Color has four jobs and they do not mix: holding up the page, writing, showing data and
warning of a state. Text never carries the color of a series.

| Name                   | What for                      | Light                                                       | Dark                                                        |
| ---------------------- | ----------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------- |
| Background             | the page                      | `#f9f9f7`                                                   | `#0d0d0d`                                                   |
| Sheet                  | pieces and controls           | `#ffffff`                                                   | `#1a1a19`                                                   |
| Veil                   | tracks and selection          | black at 5%                                                 | white at 7%                                                 |
| Ink                    | titles and figures            | `#0b0b0b`                                                   | `#f0efec`                                                   |
| Ink 2                  | support and labels            | `#52514e`                                                   | `#c3c2b7`                                                   |
| Ink 3                  | chart axes                    | `#6b6a65`                                                   | `#a3a29a`                                                   |
| Edge                   | sheet border                  | black at 10%                                                | white at 10%                                                |
| Grid                   | chart grid, rows              | `#e8e7e1`                                                   | `#2c2c2a`                                                   |
| Axis                   | zero axis, background series  | `#c3c2b7`                                                   | `#4a4a46`                                                   |
| Series 1 to 6          | categories, in fixed order    | `#2874d1` `#eb6834` `#1baf7a` `#eda100` `#e87ba4` `#008300` | `#3987e5` `#d95926` `#199e70` `#c98500` `#d55181` `#0ca30c` |
| Step 1 to 5            | quantity, a single tone       | `#86b6ef` `#5598e7` `#256abf` `#184f95` `#0d366b`           | `#184f95` `#256abf` `#5598e7` `#86b6ef` `#b7d3f6`           |
| Two directions, 1 to 5 | below and above a midpoint    | `#b93432` `#e48482` `#f0efec` `#6da7ec` `#256abf`           | `#da6e6b` `#a13632` `#383835` `#1e5fae` `#5395e4`           |
| Up / Down              | variation for and against     | `#006300` / `#b42a2a`                                       | `#3cc23c` / `#f08080`                                       |
| Warning / Failure      | attention icon, loading error | `#fab219` / `#d03b3b`                                       | `#fab219` / `#e66767`                                       |

The background is almost white and neutral: the beige gray is over. The dark mode has its own values,
chosen one by one; it is not the light one turned around.

Rules:

- The series go in fixed order and are not recycled. There are six; from the seventh on they are joined into "Otros".
- The color follows the series, not its position: a filter does not repaint those that remain.
- The state colors are reserved: they are not used as a series and always go with a sign or icon.

### Type

A single family, that of each device's system (`system-ui`): nothing has to be loaded and it reads
the same as the rest of the device. The hierarchy comes from size and weight.

| Name                                | Size / line | Weight |
| ----------------------------------- | ----------- | ------ |
| Main figure (a single one per page) | 56 / 60     | 650    |
| Figure                              | 30 / 36     | 650    |
| Page title                          | 28 / 34     | 650    |
| Section title                       | 18 / 26     | 650    |
| Piece title                         | 15 / 22     | 600    |
| Text                                | 14 / 20     | 400    |
| Support                             | 13 / 20     | 400    |
| Label                               | 12 / 16     | 500    |

Numbers in a column go with fixed-width figures. The thin figure of Tinta (weight 300) goes away.

### Measures

- **Space**: multiples of 4. 4 between an icon and its text, 8 between controls, 12 between title and
  chart, 16 between sheets, 20 of inner margin of the sheet, 32 of side margin of the page,
  40 between sections.
- **Corners**: 4 on a data mark, 8 on a control, 12 on a sheet, full on tracks.
- **Sheet**: one step lighter than the background, with a 1 px edge and without shadow. The shadow is left only
  for what floats (tooltips, menus).
- **Height**: the sheet measures what its content measures; the sheets of one row are made equal.

### Controls

36 px high on desktop and 44 on phone. A single filled button per screen. The filters go in
a row above the pieces, never inside a sheet: the name in ink 2 and the value in ink.
Options that exclude each other, in a group on veil. Tabs with a 2 px line under the active one.

### The piece

Every piece is built the same way: a title that says what is measured (15 / 600), a support line with the unit
and the period, the legend at the top right and the data taking up the rest. No frame inside the
frame: the table and the chart carry no box of their own.

States, all three with the title of the piece in sight: **loading** shows the silhouette of the
chart; **no data** and **error** say what happened in one sentence and offer a button ("Quitar
filtros", "Reintentar").

On phone the table turns into a list, the indicators share a sheet and the line chart is read by
touching it: the values of that week appear above the chart.

### Chart rules

First the form is chosen according to what the data has to say; color comes last.

- **Line**: 2 px, round joins, a point at the end with a ring of the sheet color and the last
  value written beside it, in ink. Fill under the line, if any, at 10%.
- **Bar**: 24 px wide at most, the data tip rounded at 4 and the base straight on the
  axis. 2 px of air between neighboring bars. The axis starts at zero.
- **Parts of a total**: segmented bar, not pie or donut. 2 px of air between parts and the value
  written inside.
- **Progress against a target**: an 8 px bar on its track with the percentage beside it. It replaces the
  arc gauge.
- **Quantity in color** (heat map): a single tone in five steps, with the "less / more" scale in
  sight.
- **Grid** faint and continuous; the zero axis, one step more marked. The support line says the unit,
  so the axis carries no title.
- **Legend** whenever there are two series or more. A single vertical axis per chart.
- **On hovering**: a vertical line and a floating tooltip with the values of that point.
- **Table**: header without background, rows of 44 px, a thin bar per row for comparing, the
  variation with a sign and an icon when the row is below the target.

## What was measured

Series palette, with the palette validator (separation for color blindness, separation in normal
vision, lightness band, saturation and contrast against the sheet):

| Mode  | Result | Closest pair                                                                               |
| ----- | ------ | ------------------------------------------------------------------------------------------ |
| Light | passes | series 4 and series 3: 9.1 with protanopia (minimum 8), 22.9 in normal vision (minimum 15) |
| Dark  | passes | series 4 and series 3: 8.4 with protanopia, 19.8 in normal vision                          |

In light, series 3 (2.74:1) and series 4 (2.11:1) stay below 3:1 against the sheet. That is why those
series never go alone: they carry the written value or a table beside them.

Text contrast (WCAG; the minimum is 4.5:1):

| Text    | Light, on sheet / background | Dark, on sheet / background |
| ------- | ---------------------------- | --------------------------- |
| Ink     | 19.68 / 18.67                | 15.15 / 16.90               |
| Ink 2   | 7.94 / 7.53                  | 9.72 / 10.85                |
| Ink 3   | 5.42 / 5.14                  | 6.79 / 7.58                 |
| Up      | 7.54 / 7.15                  | 7.44 / 8.31                 |
| Down    | 6.35 / 6.03                  | 6.72 / 7.50                 |
| Failure | 4.80 / 4.56                  | 5.39 / 6.02                 |

Number written inside a segment: black on series 2, 3 and 4 in both modes (white
gave 3.20 and 2.82 on series 2 and 3 in light, and it was changed). On series 1: white in light,
4.66:1 since another change (it gave 4.42 with the previous blue); black in dark, 5.41:1.

## What was not tested

- That the app's chart library can draw each rule. The pieces use their own SVG.
- Touching the chart on a real phone. It was looked at in the browser, at 390 px.
- The tablet was drawn in another change, but only in the browser: not on a real tablet.
- In `escritorio.html` the chart tooltip is fixed at week 42 so that it is seen in the
  screenshot; the one that follows the cursor was tested on the canvas.
- The app was not started: none of this is in code.

## What was added to the base

The saved theme asks for things the approved base did not have. They were drawn on the canvas and are in
`docs/brand/rediseno/faltantes.html`; the tablet, in `capturas/tableta-*.png`.

- **Series 5 and 6**: a pink and a green, in that order. All six pass the validator in both modes.
- **The blue of series 1, in light, moves from `#2a78d6` to `#2874d1`.** With the previous one, neither white
  (4.42:1) nor ink (4.46:1) passed inside the segment. With the new one white gives 4.66:1. The
  palette was validated again in full.
- **Quantity in five steps, not six**: the theme keeps five. They were chosen so that the lightest
  step is seen on the sheet (2.11:1 in light, 2.15:1 in dark; it asks 2:1) and so that every step
  can carry its number at 4.5:1 or more. That is why no step falls in medium lightness, where neither
  white nor ink passes.
- **Two directions, five steps**: red below, blue above and a neutral gray in the middle. The two arms
  have the same lightness. The middle step is almost not told apart from the sheet on purpose: it is
  "nothing". The direction is said by the sign and the number; color reinforces it.
- **The text on a data color** is not saved: it is computed. It goes in white or in ink
  (`#0b0b0b`), whichever gives more contrast. With that rule, the worst case of the three palettes gives 4.66:1
  in light and 4.99:1 in dark.
- **Tablet**: the reference page needs no separate design. Its pieces have a base
  width (300, 340, 480, 560 or 600 px) and arrange themselves: between 768 and 1023 px they end up in one or two
  columns. It was measured at 768, 834 and 1023 px, in light and dark, and it does not overflow sideways.

### Which value of the base goes in each token of the theme

| Theme token               | Value of the base                                                               | Light     | Dark      |
| ------------------------- | ------------------------------------------------------------------------------- | --------- | --------- |
| `background`              | Background                                                                      | `#f9f9f7` | `#0d0d0d` |
| `foreground`              | Ink                                                                             | `#0b0b0b` | `#f0efec` |
| `surface`                 | Sheet                                                                           | `#ffffff` | `#1a1a19` |
| `surfaceForeground`       | Ink                                                                             | `#0b0b0b` | `#f0efec` |
| `muted`                   | Veil, already blended over the background                                       | `#ededeb` | `#2a2a29` |
| `mutedForeground`         | Ink 2                                                                           | `#52514e` | `#c3c2b7` |
| `primary`                 | Ink: the filled button                                                          | `#0b0b0b` | `#f0efec` |
| `primaryForeground`       | Background                                                                      | `#f9f9f7` | `#0d0d0d` |
| `accent`                  | Veil, blended over the sheet: what is under the cursor or selected              | `#f3f3f3` | `#2a2a29` |
| `accentForeground`        | Ink                                                                             | `#0b0b0b` | `#f0efec` |
| `border`                  | Edge, already blended over the sheet                                            | `#e7e7e7` | `#313130` |
| `ring`                    | Focus: series 1 in light, one step lighter in dark                              | `#2874d1` | `#6da7ec` |
| `danger`                  | Down in light: it is used as text, and the failure red does not pass (ADR 0213) | `#b42a2a` | `#f08080` |
| `dangerForeground`        | The one with more contrast                                                      | `#ffffff` | `#0b0b0b` |
| `warning`                 | A dark amber in light, for the same reason; the warning one in dark (ADR 0213)  | `#7b5600` | `#fab219` |
| `success`                 | Up                                                                              | `#006300` | `#3cc23c` |
| `chart1` to `chart6`      | Series 1 to 6                                                                   | as above  | as above  |
| `chartSequential1` to `5` | Step 1 to 5                                                                     | as above  | as above  |
| `chartDiverging1` to `5`  | Two directions, 1 to 5                                                          | as above  | as above  |
| `chartGrid`               | Grid                                                                            | `#e8e7e1` | `#2c2c2a` |
| `chartAxis`               | Axis                                                                            | `#c3c2b7` | `#4a4a46` |
| `chartAxisLabel`          | Ink 3                                                                           | `#6b6a65` | `#a3a29a` |
| `chartTooltip`            | Sheet                                                                           | `#ffffff` | `#1a1a19` |
| `chartTooltipForeground`  | Ink                                                                             | `#0b0b0b` | `#f0efec` |
| `chartTooltipBorder`      | Edge, same as `border`                                                          | `#e7e7e7` | `#313130` |
| `shadow`                  | Black: only for what floats, the sheet carries no shadow                        | `#000000` | `#000000` |

`accent` is not the brand color: in the app it is the background of what is under the cursor or
selected, and that is why it takes the veil. The blue of the switch turned on belongs to the controls.

`chartGrid`, `chartAxis` and `chartAxisLabel` today follow another color (`muted`, `border`,
`mutedForeground`). In the base they do not match those, so the factory theme fixes them.

Edge and veil are transparent in the base (black at 10% and at 5%; white at 10% and at 7%). The
theme saves colors without transparency, so they go already blended. The support text on the blended
veil gives 6.77:1 in light and 8.02:1 in dark. If another change decides that the theme admits
transparency, they go as they are.

### Missing tokens

Another change adds them, with its schema version raise, its conversion and its test:

| New token | What for                           | Light     | Dark      | Today                                                            |
| --------- | ---------------------------------- | --------- | --------- | ---------------------------------------------------------------- |
| Up        | the variation in favor             | `#006300` | `#3cc23c` | uses `success`; the value is the same                            |
| Down      | the variation against              | `#b42a2a` | `#f08080` | uses `danger`, which is another red (`#d03b3b`): that of failure |
| Track     | the background of the progress bar | `#cde2fb` | `#0d366b` | does not exist                                                   |

Up and Down are a variation; `success` and `danger` are a state. That is why they go separately even if one
coincides: a theme may want the failure red different from that of a drop.

No token is needed for the text on a data color (it is computed) or for Ink 3 (it is
`chartAxisLabel`).

### What was measured in another change

With the palette validator, in light on `#ffffff` and in dark on `#1a1a19`:

| What                                                   | Light  | Dark   | It asks       |
| ------------------------------------------------------ | ------ | ------ | ------------- |
| Six series, neighbors, with color blindness            | 9.1    | 8.4    | 8 or more     |
| Six series, neighbors, normal sight                    | 19.6   | 19.3   | 15 or more    |
| Two directions, all against all, with color blindness  | 15.4   | 17.4   | 8 or more     |
| Two directions, all against all, normal sight          | 19.2   | 17.3   | 15 or more    |
| Quantity: lightness in order and steps of 0.06 or more | passes | passes | passes        |
| Quantity: the lightest step against the sheet          | 2.11:1 | 2.15:1 | 2:1 or more   |
| Text on a data color, the worst case                   | 4.66:1 | 4.99:1 | 4.5:1 or more |
| Focus against the sheet                                | 4.66:1 | 6.96:1 | 3:1 or more   |

In light, series 3, 4 and 5 do not reach 3:1 against the sheet (2.82, 2.17 and 2.69). The same holds as
for 3 and 4: every series carries its label or its legend, and there is a table view.

**Cap of three series where all are compared with all.** In bars, lines and parts of a total
each series has two neighbors, and all six pass. In a scatter chart or a map any
series can end up next to any: there it was measured that the first three pass in both modes
(9.2 and 9.4 with color blindness) and that with four they no longer do (orange and yellow give 13.7 in light; in dark,
4.8 with color blindness). With more than three, those charts are split into panels.

What was not tested: the tablet on a real device, and that the saved theme accept these values, which
is another change.

## How it is applied

None of this is done in this PR. They are separate tasks, in this order:

1. **Theme**: the base becomes the factory theme instead of Tinta. It has to be decided which value of
   the base goes in each token of the saved theme. If a token is missing, the theme schema goes up a
   version, with its conversion and its test. Themes a user has already saved are not touched.
2. **Code scales** (`packages/core/src/theme-scales.ts`): type, space, corners, control heights
   and a new scale for the charts with the values of "Chart rules".
3. **Viewer** (ADR 0166): the cell becomes the sheet of this base and the grid drops the fixed row
   height.
4. **Charts, tables and controls**: each widget type, against its reference piece.

This ADR replaces, when it is applied, what ADRs 0146 and 0149 say about the palette, the type
and the figure of Tinta.
