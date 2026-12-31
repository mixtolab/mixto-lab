# 0209. The bullet indicator and the highlighted number with text

Phase and task: Task

Date: 2026-11-29. Status: proposed. F2 task 12, second batch. It touches no sensitive
paths: it adds two packages in `packages/`, a file, an entry and `BaseFigure` in
`packages/widgets-kit/`, five color classes in `apps/web/src/app/globals.css`,
keys in `apps/web/messages/`, cases in `apps/web/e2e/` and `pnpm-lock.yaml`. No migrations.
It follows the mold of ADR 0173 and the common piece of 0184.

## What was missing

The first batch brought the card, the row and the gauge. The internal record
("Catalog of F2 widgets") puts in the second batch of Indicators the **bullet indicator**
(value, target and ranges) and the **highlighted number with text**.

## Decision

### 1. Two packages, one type each

| Package                            | Type               | Slots                                                               |
| ---------------------------------- | ------------------ | ------------------------------------------------------------------- |
| `packages/widget-bullet-chart`     | `bullet-chart`     | `value` (1 measure), `goal` (0 to 1), `ranges` (0 to 3, the limits) |
| `packages/widget-highlight-number` | `highlight-number` | `value` (1 measure)                                                 |

Both read the first row, declare `compare: false` and emit no events (`events: {}`), like the
gauge.

### 2. The bullet: what it draws

It is drawn with the base of ADR 0198 (point 7). From top to bottom, stuck to the top: the figure
(`BaseFigure`); how much of the target it has reached, like the progress of the base ("Meta" on the left, "**74,9 %**
de 47,5 M" on the right); the drawing, in a track with a round tip (`rounded-pill`); and the start and
the end of the scale (muted `caption`).

- **The scale** goes from the lowest to the highest of what has to be shown (value, target and limits), with
  zero always inside: the bar is born at zero, towards the right or, if the value is negative,
  towards the left. The start and the end are written from the data that gives them, as it arrived, not
  from the calculation (ADR 0173, "What is assumed").
- **The ranges.** The limits are where each range ends: with `b1 < b2 < b3`, they go from the start to
  `b1`, from `b1` to `b2` and from `b2` to the end. The last limit only ensures how far the scale reaches.
  Up to three (`MAX_RANGES`), those of a traffic light. A single limit separates nothing: a background remains, as
  without ranges. They are ordered and repeats are removed.
- **The tone of the ranges** comes from the steps of a single tone of the theme (`chartSequential1` to `3`),
  which the base asks "for heat maps and ranges". The best range takes step 1, the same as the
  track without ranges (the base draws the progress track with its first step); the worst, 3. If what is
  good is going up (or "none"), the worst is the bottom one; if it is going down, the top one. The theme already brought
  those colors but without a class: `globals.css` adds `fill-chart-sequential-1` to `5`, tied to their
  variables `--mx-chart-sequential-*`.
- **The value bar** takes the middle third, with the accent color (`ACCENT_FILL` of the
  piece). It moves to `success` when the target is met: reaching it if what is good is going up, not going past it
  if it is going down; with "none" it is not marked. "Reaching" is the progress as it is written
  (`write.progress`): 99.996% does not meet it.
- **The target** is a vertical line of 2 px (`--mx-border-thick`) in `foreground`.
- **For a screen reader**, the drawing is an image with its description: the value, the scale,
  the target and the ranges. The conjunction of the ranges goes in the key (`summaryTwoRanges`,
  `summaryThreeRanges`) and not in `write.list`: `list` joins with the workspace language, and the sentence
  is in that of the screen.
- **Size.** Two rows high, like the card and the gauge. Wider than them (4 columns on
  desktop, 6 on tablet, 12 on phone): a bar is read by its length.

### 3. The bullet does not draw with the chart layer

It is the same reason as the gauge (ADR 0173, point 7), which ADR 0194 did not change: the bullet has no
axes, legend, tooltip or click, and the layer brings the whole library for three rectangles and a line.
It is an SVG that stretches to its cell (`preserveAspectRatio="none"`) inside a box of fixed height
of the theme scale (`h-4`), with theme classes and without `style`. That is why ADR 0194 and
0205 do not apply. Nor does the `valueIs` rule of task 15: it is for the marks the layer draws.
Nor the part of a whole of `@mixto/charts/share`: the bullet writes no parts, only the progress
towards the target, which already belonged to the common piece.

### 4. The highlighted number: what it draws

Like the net sales of the reference page of the base, with its sentence below: the main figure
(`BaseFigure` in `BASE_MAIN_FIGURE`) and, below, in support text (`body`, `mutedForeground`), what
whoever builds the page writes, with its line breaks (`whitespace-pre-line`). The text is **content of the
page**, like the cell title: it does not go through the language keys and looks the same in es and in en.
The widget has no texts of its own and does not declare `next-intl`. Without text, the figure is left alone.

A text with values inside ("{valor} clientes nuevos") is another widget of the catalog ("Text with
format and dynamic values", Content): it is not built here.

### 5. What the person can edit

**Bullet (`bullet-chart`)**

| Option             | Values                                  | Default  | Why that value                                                        |
| ------------------ | --------------------------------------- | -------- | --------------------------------------------------------------------- |
| `goal`             | a number, or empty                      | empty    | The target of the slot rules; this one is the fallback.               |
| `ranges`           | up to 3 numbers                         | none     | Those of the slot rule if they bring one; these, as a fallback.       |
| `format`           | `auto`, `number`, `percent`, `currency` | `auto`   | As in the card (ADR 0173).                                            |
| `decimals`         | 0 to 10, or empty                       | empty    | As in the card.                                                       |
| `abbreviate`       | `auto`, `always`, `never`               | `auto`   | As in the card.                                                       |
| `goodWhen`         | `up`, `down`, `neither`                 | `up`     | It orders the tone of the ranges and says what meeting is.            |
| `accent`           | `chart1` to `chart6`                    | `chart1` | The color of "the current series", as in the card.                    |
| `highlightReached` | yes / no                                | yes      | As in the gauge.                                                      |
| `showGoal`         | yes / no                                | yes      | If there is a target, it is to see how much is missing.               |
| `showScale`        | yes / no                                | yes      | Without the scale, the length of the bar does not say how much it is. |

The limits of the option are written with the form of the value; those of the slot, with their column.

**Highlighted number (`highlight-number`)**

| Option       | Values                                  | Default | Why that value                                              |
| ------------ | --------------------------------------- | ------- | ----------------------------------------------------------- |
| `text`       | text of up to 280 letters               | empty   | Whoever builds the page writes it; empty, the figure alone. |
| `format`     | `auto`, `number`, `percent`, `currency` | `auto`  | As in the card.                                             |
| `decimals`   | 0 to 10, or empty                       | empty   | As in the card.                                             |
| `abbreviate` | `auto`, `always`, `never`               | `auto`  | As in the card.                                             |
| `align`      | `start`, `center`                       | `start` | Stuck to the start, like every indicator (rule 3).          |

### 6. The names of the list values, in the piece

The names the properties panel shows for each value of `FORMATS`, `ABBREVIATE`,
`GOOD_WHEN` and `ACCENTS` were written in each widget that uses them (five), and those of form and
abbreviation, also in `series-schema.ts`. The two of this batch would have written them again. They now live
in `@mixto/widgets-kit/option-labels` (without Zod) and `series-schema.ts` exports them again
from there, so that the series widgets do not change. The two new widgets import them.

### 7. The base of ADR 0198, and what the theme does not have yet

Rule of the team of 29-Nov-2026: everything visible is done with the base of ADR 0198
(`docs/brand/rediseno/`), not with Tinta. The base has no bullet or highlighted number: their
closest pieces were taken, the indicator "Venta neta" of `escritorio.html` (main figure,
sentence below and progress against the target) and the rules of `sistema.html` (type, "Data: quantity").

**The figure.** The base writes the unit of the same size and weight as the digits (`48,2 M`), and the
`Figure` of the common piece (Tinta) makes it smaller. The piece adds `BaseFigure`, which the two widgets use;
the card, the row and the gauge stay with `Figure` until another change.

**What the base asks and the theme does not have** (it was not written by hand; the closest of the theme was used):

| The base                                 | What was used                           | Missing piece |
| ---------------------------------------- | --------------------------------------- | ------------- |
| Figure, 30/36, weight 650                | `displaySmall` (32/36), `strong` (600)  | -             |
| Main figure, 56/60, weight 650           | `display` (40/44), `strong` (600)       | -             |
| Progress track, 8 px high                | `h-4` (20 px, four space units)         | -             |
| Track, color `--track` (= first step)    | `chartSequential1` of the current theme | -             |
| Colors of the base (ink, sheets, series) | those of the current theme (Tinta)      | -             |

The 20 px track is higher than the 8 of the base on purpose: the background ranges and the value
bar (a third of the height) need height to be told apart. When the theme brings the steps of the base,
`BASE_FIGURE` and `BASE_MAIN_FIGURE` change in the piece and not in each widget.

## What is assumed, and what happens if it fails

- **That the theme separates its steps of a single tone.** A theme that makes them equal leaves the ranges without
  visible separation: the bar, the target and the description remain. It belongs to the theme, not the widget.
- **That the limits are numbers of the same unit as the value.** If they are not, the drawing makes no
  sense, but each written number is the one that arrived.
- **That the first row is the indicator**, as in the first batch.

## How it is checked

- `pnpm turbo run test --filter=@mixto/widget-bullet-chart --filter=@mixto/widget-highlight-number`:
  the contract suite with the frozen copy of version 1, the component in es and in en with the
  real language files, the options against the schema and the scale (`scale.test.ts`). The
  code rules are looked at by `packages/widgets-kit/src/rules.test.ts`, and the classes, by
  `apps/web/src/lib/theme-tailwind.test.ts`.
- `apps/web/e2e/indicadores.spec.ts` and `indicadores-telefono.spec.ts`: the two types on the indicators
  page (two of each, one with slots and another with options) and on the states one, on
  desktop and on phone, in es and in en. They measure that the bullet fills the width of its cell without
  stretching it.
- The screenshots, in `docs/brand/widgets/indicadores/`.

## What remains

- **The list names in the earlier widgets.** `kpi-card`, `kpi-row`, `goal-gauge`,
  `ranking-list` and `table` keep their copy. Changing them to `option-labels` changes no frozen
  schema; it is minor and not part of this task: it goes to another change.
- **The events.** Neither of the two emits `select` (ADR 0195). The card does since its
  version 2; if it is wanted here, it is a version 2 of each type.
- **The period comparison** (`compare: true`), when it is asked for these two.
