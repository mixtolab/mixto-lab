# 0214. The scales of the new base

Phase and task: -

Date: 2026-11-30. Status: accepted. It applies
[ADR 0198](0198-redesign-of-the-page-and-its-widgets.md) after
[ADR 0213](0213-the-factory-theme-moves-to-the-new-base.md).

## What was happening

The factory theme already had the colors and the type of the base, but the measures were still those
of Tinta: corners of 2 px, the figure in a thin weight, space in steps of 5 and controls of 40. And the
base brings rules for charts (line of 2 px, bar of 24 at most, track of 8) that did not
exist anywhere as a value.

## Decision

### The type

The steps keep their name and take the values of the base, so as not to rename each use:

| Step           | Role in the base              | Size / line | Before  |
| -------------- | ----------------------------- | ----------- | ------- |
| `caption`      | Label                         | 12 / 16     | same    |
| `support`      | Support                       | 13 / 20     | new     |
| `body`         | Text                          | 14 / 20     | same    |
| `bodyLarge`    | Piece title                   | 15 / 22     | 16 / 24 |
| `subtitle`     | Section title                 | 18 / 26     | 18 / 28 |
| `heading`      | no role in the base; it stays | 20 / 28     | same    |
| `title`        | Page title                    | 28 / 34     | 24 / 32 |
| `displaySmall` | Figure                        | 30 / 36     | 32 / 36 |
| `display`      | Main figure                   | 56 / 60     | 40 / 44 |

- **`figure` weighs 650** (it was 300). It is the weight of figures and of page and
  section titles. `strong` stays at 600, which is that of the piece title.
- **The figure of an indicator is `displaySmall` on every screen size.** Before it moved to
  `display` from tablet up. `display` is left for the main figure, only one per page: the widget
  that has it asks for it.

### The corners

The factory radius goes from 2 to **8**, that of a control. With the multiples that already existed (0.5; 1;
1.5) it gives the three of the base: 4 on a data mark, 8 on a control and 12 on a sheet.

### Space and heights

- The factory space unit goes from 5 to **4**: all space is a multiple of 4.
- A control measures **36** in height (it was 40). What is touched with a finger stays at 44.
- The inner margin of a sheet goes from 16 to **20**.

### The chart measures

A new scale, `chartScale`, with what the chart rules say:

| Measure                                       | Value   |
| --------------------------------------------- | ------- |
| Thickness of a line                           | 2       |
| End point of a line: radius and ring          | 4 and 2 |
| Fill under a line                             | 10%     |
| Maximum width of a bar                        | 24      |
| Tip of a bar                                  | 4       |
| Air between bars and between parts of a total | 2       |
| Height of a progress bar and of its track     | 8       |

It comes out as variables `--mx-chart-*` and the track has its class (`h-track`). The chart layer
does not use them yet: that is another change. Here they are left as a value, so that nobody writes them by hand.

The sparkline line goes from 1.25 to 1.5.

## What does not go into a saved theme

A theme saves colors, radius, space unit, density and typefaces. The type scale, the weights
and the control heights are **not** of the theme (ADR 0141): they belong to the code, the same for everyone.

Consequence: a theme converted from version 2 keeps its colors, its radius of 2, its unit
of 5 and its typeface (ADR 0213), but takes the new type scale, the weight of figures and the control
height. It looks almost as before, not identical. For it to be identical, those scales would have to
be theme settings, which is a change of schema that nobody asked for. This is on record so that the team
decides it if it matters.

## What is left for other tasks

- That page and section titles use weight 650: today their components ask for `strong`.
- That the chart layer read `chartScale`.
- That the progress bar of the bullet indicator use the track of 8: today it measures 16 because it
  carries the ranges inside.
- That the controls use the new height and corners where they have measures of their own.

## What was measured

- The factory radius by its multiples gives 4, 8 and 12, and the tip of a bar is the corner of a
  data mark.
- Every component measure is a multiple of 4, in both densities.
- Each type step is larger than the previous one and its line is enough for it.
- A version 2 theme with changes keeps its radius and its space unit on changing the factory
  ones (the fixed examples of the conversion did not change).
