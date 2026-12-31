# 0186. The sparkline thickness and the layout measures of the widgets, in the theme scales

Phase and task: Fix

Date: 2026-11-27. Status: accepted, reviewed. Fix (N3), before task 13. It
touches no sensitive paths: the change is in `packages/core/src/theme-scales.ts`,
`apps/web/src/lib/theme-css.ts`, `apps/web/src/lib/token-catalog.ts`, `apps/web/src/app/globals.css`,
`packages/widgets-kit/src/`, `packages/widget-kpi-row/src/`, `packages/widget-kpi-card/src/`, the
texts of the token catalog and their tests. The theme schema does not change.

## What was happening

Task 12 (ADR 0173) left in the indicator widgets measures that did not come out of the theme:

- **The sparkline** (the line of the mini chart) went at 1 px (`--mx-border-thin`): the Tinta mockup
  approved it at 1.25 px (`docs/brand/mockup/values.md`), and the theme only had thicknesses of 1 and 2.
- **Two layout measures written in classes:** the minimum width of a column of the indicator
  row (`minmax(min(100%,10rem),1fr)`) and the cell widths from which the figure inside
  the gauge grows (`@min-[10rem]:` and `@3xs:`, which in Tailwind is 16 rem).
- **Two written thicknesses that ADR 0173 did not name** (review, K6b): the line between
  indicators of the row (`w-px`) and the stroke of the variation arrow (`stroke-2`). The ADR
  said "there is no thickness written by hand", and it was not true.

Nothing prevented the widgets of tasks 13 to 18 from writing their own.

## Decision

### 1. They go to the theme scales, not to the saved document

ADR 0141 (point 1) already decided it: the saved document has only the semantic things a workspace
can change (colors, base radius, space unit, density and typefaces); the scales and the
component measures live in `packages/core/src/theme-scales.ts` and come out compiled, with the theme
of each request, as `--mx-*` variables (`themeCss`). The border thicknesses were already there. That way
a new component token does not force a new version of the document: **the saved theme does not
change shape, there is no version 3 or conversion**, and `packages/core/schemas/` is not touched. The factory
theme brings them because every compiled stylesheet brings them, saved or not.

The issue and the assignment said "saved theme"; the orchestrator clarified on 27-Nov-2026 that it was the
theme scales. If some day a workspace has to be able to change the thickness of its sparkline, that is a
change of ADR 0141, with its own schema version and its conversion, not of this fix.

### 2. The names and which scale each goes in

| Scale (`theme-scales.ts`)     | Value       | Px   | Comes out as                                 | It is used with                                     |
| ----------------------------- | ----------- | ---- | -------------------------------------------- | --------------------------------------------------- |
| `strokeScale` (new)           | `spark`     | 1.25 | `--mx-stroke-spark: 1.25px`                  | `stroke-(length:--mx-stroke-spark)`                 |
| `strokeScale` (new)           | `icon`      | 2    | `--mx-stroke-icon: 2px`                      | `stroke-(length:--mx-stroke-icon)`                  |
| `layoutScale` (new)           | `columnMin` | 160  | `--mx-layout-column-min: 10rem`              | `minmax(min(100%,var(--mx-layout-column-min)),1fr)` |
| `cellBreakpointScale` (new)   | `sm`        | 160  | `--container-cell-sm: 10rem` (`globals.css`) | `@cell-sm:`                                         |
| `cellBreakpointScale` (new)   | `md`        | 256  | `--container-cell-md: 16rem` (`globals.css`) | `@cell-md:`                                         |
| `borderScale` (already there) | `thin`      | 1    | `--mx-border-thin: 1px`                      | `before:w-(--mx-border-thin)`                       |

`sizePrimitives` adds 160 and 256. The token catalog adds two groups, "Trazos de dibujo" and
"Disposición dentro de una celda" (keys `settings.appearance.catalog.groups.strokes` and
`.layout`), and its test demands that each value of each new scale appear in both modes.

**Why a separate thickness and not a step of `borderScale`.** `borderScale` is a closed list of
box borders (`thin`, `thick`) and of focus, and a box border goes in whole pixels: with 1.25 px
the browser rounds it or draws it blurry. An SVG stroke is smoothed and admits fractions. A
step `borderScale.spark` would also have given `--mx-border-spark`, the name of a border. That is why
`strokeScale` is another scale, that of what is drawn with a stroke. The variation arrow goes in there
(`icon`) because its stroke goes in units of the drawing and grows with the icon, like that of the icons of
`@mixto/ui` (`lucide-react`, 2 by default): it is not a 2 px border. With `stroke-width: 2px` in an
SVG, the CSS pixel is the unit of the drawing, so it looks the same as with `stroke-2`.

**Why the cell widths are not variables.** A `@container` query, like a `@media`, cannot
read a CSS variable. The same happens as with `breakpointScale` (ADR 0141, point 7): a theme does not
change them, `globals.css` repeats them as `--container-cell-*` and a test compares the two lists.
They are called `cell-*` and not `sm`/`md` loose because Tailwind already has `--container-sm` (24 rem) and the
app uses them for maximum widths (`max-w-sm`); these are the breakpoints of **a cell**.
`--container-*` is not deleted: the app uses those widths in 26 lines of 19 files
(`git grep -c -E 'max-w-(3xs|2xs|xs|sm|md|lg|xl|[2-7]xl)' -- apps/web/src packages/ui/src`, adding up
the count of each file).

**Why `columnMin` and not `indicatorColumn`.** It is the measure of any widget that puts its
parts side by side and breaks them into lines when they do not fit (design rule 8 of ADR 0173); today
the indicator row uses it, and a bullet table or a legend could use it the same.

### 3. What does not change in the measure, and what does

- The gauge figure grows at the same widths as before (10 rem and 16 rem); the column of the
  row stays at 10 rem; the line between indicators stays at 1 px; the arrow keeps stroke 2 in its
  drawing of 14. **The only thing that changes to the eye is the sparkline: from 1 to 1.25 px.**
- The gauge and the end point of the sparkline keep the space unit (`--spacing`, 5 px):
  they are not written by hand.

### 4. A rule that looks at every widget, over the CSS it compiles

The rule does not look at class names but at the CSS Tailwind compiles from them, so it holds for
any class of the measure and container query families of Tailwind. No name
gets past it. It lives in `apps/web/src/lib/theme-tailwind.test.ts`, in the test «los widgets no
escriben medidas: se mira el CSS que compilan sus clases». It goes in the app because it needs Tailwind and
`globals.css`, which belong to the app; `@mixto/widgets-kit` does not declare Tailwind.

It takes each word of each quoted text of `packages/widget-*/src` and of
`packages/widgets-kit/src` (without the tests or the comments) and compiles it with a new
compiler, the same as the app's. In what comes out inside `@layer utilities`, it gives red with:

- **a written length** in a declaration, with any CSS length unit (`px`, `rem`, `em`,
  `lh`, `ch`, `cm`, `mm`, `in`, `pt`, the viewport ones with `s`, `l` or `d` in front and the container ones
  `cq*`). `w-px`, `border-2`, `border-b`, `ring-1`, `ring-offset-2`, `outline-offset-2`,
  `w-[3cqw]` and `minmax(…,10rem)` see it. A length of zero (`m-0`) is not a measure.
- **a variable that is not of the theme**: only `--mx-*`, `--tw-*` (those of Tailwind) and `--spacing` count.
  `max-w-xs`, `basis-xs`, `columns-xs` and `w-(--container-3xs)`, which read
  `--container-*`, see it.
- **a stroke thickness that is not a variable** (`stroke-2` gives `stroke-width: 2`, without a unit).
- **a `@container` query with a width that is not of `cellBreakpointScale`**, or a `@media`
  with one that is not of `breakpointScale`.

Besides, in what is written: **every container breakpoint** (`@x:`, `@min-x:`, `@max-x:`, also
behind another variant) **has to be `cell-<paso>` with a step of the scale**. That way
`@cell-lg:`, which generates nothing and would not be seen in the CSS, gives red, and also `@max-3xs:`, although its width
(16 rem) coincides with that of `cell-md`.

The only exception is `sr-only`: its 1 px box hides a text from sight and leaves it to the screen
reader. It is not a measure of the page.

The test checks first that it sees the widget classes (`@container`, `font-figure`), and
afterwards that those that read the new scales come out with their variable or their cell width. Each form
written by hand has its case, which gives red: those of before and those the review saw pass.
Those of the theme have another case, which passes. With main's widgets it gives red on the five measures
(`10rem` of the row, `w-px`, `stroke-2`, and `@min-[10rem]` and `@3xs` of the figure). A new widget
is covered without copying anything.

What is not a class is still looked at by `packages/widgets-kit/src/rules.test.ts`: the thickness or the
size of a drawing written as an attribute (`strokeWidth`, `stroke-width`, `width`, `height`), which
does not go through the CSS.

`apps/web/src/lib/theme-tailwind.test.ts` adds two tests: every `--mx-*` variable a
widget or the common piece names is written by the theme (a class like `stroke-(length:--mx-stroke-spark)` carries no
`var(`, so the app's test did not see it), and the `--container-cell-*` of `globals.css`
are those of `cellBreakpointScale`, each with its compiled variant.

`packages/core/src/theme-tinta.test.ts` ties the values to the mockup: `strokeScale.spark` is the
thickness of the row "Chispa de un indicador" of `values.md`, and `layoutScale.columnMin` is the width
of the `.kpis` rule of `tinta.html`. The cell widths of the gauge figure are not in the
mockup (the gauge is not in it, ADR 0173): they are those of before.

## What is assumed, and what happens if it fails

- **That the browser draws an SVG stroke of 1.25 px with `vector-effect: non-scaling-stroke`.**
  The screenshots of after show it (see the PR). If a browser rounded it, it would be seen at 1 px
  as before; nothing is lost.
- **That Tailwind compiles `@cell-sm:` as `@container (width >= 10rem)`.**
  `theme-tailwind.test.ts` checks it against the real compiler.
- **That the classes of a widget are written whole between quotes.** The rule compiles each
  word of each quoted text, which is also what Tailwind reads. A class that is built by
  gluing chunks (`` `stroke-${n}` ``) is not generated by Tailwind, and the rule does not see it either. If the rule
  stops seeing the widget classes, its first check gives red.

## For the tasks that follow

- **Tasks 13 to 18:** a drawing stroke goes with `strokeScale` (if you need another thickness, add it
  there with its name and its reason, do not write it); a border, with `borderScale`; the parts side by side,
  with `--mx-layout-column-min`; what changes with the cell width, with `@cell-sm:`/`@cell-md:`
  over `@container`. A new cell breakpoint goes in `cellBreakpointScale` and in
  `globals.css`, in the same PR (the test compares them).
- Design rule 6 of ADR 0173 ("Theme thicknesses") becomes: `--mx-border-thin`,
  `--mx-border-thick`, `--mx-stroke-spark`, `--mx-stroke-icon` or the space unit.
- **Ideas, not defects:** the progress of the gauge and the end point of the sparkline use the space
  unit as thickness, so they change if a workspace changes its unit (from 3 to 6 px). If that is not
  wanted, they are two more values of `strokeScale` (`gaugeProgress`, `sparkDot`). The charts with
  axes of task 13 have their own in `values.md` (2.25 and 1.5 px): they go in the chart layer,
  which receives numbers, not in these classes.

## Changes from the review

Reviewed by: Opus, high effort, on 27-Nov-2026. Nothing serious: the code does not change with the review.

What was checked and holds:

- **The rule gives red with main's code** on the four lines with the five measures, returning
  to main only `figure.tsx`, `delta.tsx` and the two `component.tsx` («1 failed | 6 passed»).
- **The two lists of the cell widths are tied in both directions:** changing only
  `--container-cell-md` in `globals.css` (to 15 rem) or only `cellBreakpointScale.md` (to 160) gives
  red in «los puntos de quiebre de la celda son los de la escala».
- **Every saved theme brings the new variables:** a theme of version 2 with its own colors, radius and unit,
  one of version 1, an empty one and one with an unreadable color compile with
  `--mx-stroke-spark: 1.25px`, `--mx-stroke-icon: 2px` and `--mx-layout-column-min: 10rem`, and the
  catalog shows the two groups in light and in dark. They do not depend on what is saved: they come out of
  `theme-scales.ts`.
- **The screenshots:** the eight of main against those of the PR give the same figures of differing pixels
  (2028, 2002, 1604 and 1589, the same in es and in en), all in the strip of the mini charts; the
  row, the arrow and the gauges do not change.

What was left as minor (it is not fixed here; the orchestrator turns it into an issue):

- The measures rule is a list of names and forms Tailwind compiles to a
  measure of its own escape it: `@max-3xs:`, `@max-sm:` and `@min-xs:` (container breakpoints of
  Tailwind, not of the cell), `basis-xs`, `columns-xs` and `w-(--container-3xs)` (container
  widths), `ring-offset-2` and `outline-offset-2`, and lengths in `cqw`, `dvh`, `svh`, `lh`, `cm`,
  `mm` or `in`. The above ("a cell breakpoint that is not of the theme") is not entirely
  true until the rule looks at the compiled CSS and not at the names.
- A `@cell-lg:` that is not in `cellBreakpointScale` generates nothing and no test sees it.
- The README of the screenshots says the comparison script is in the PR, and the PR only
  describes it.

What comes back when the gate stops taking `auto-fit` for an isolated test: the two lines
of `rules.test.ts` with `repeat(4,…)` go back to `repeat(auto-fit,…)`, the form the
widgets use, and the expression of `theme-tinta.test.ts` asks again for `repeat(auto-fit,` in the rule
`.kpis` of the mockup instead of accepting anything before `minmax`.

### The three minor ones, fixed in the same PR (27-Nov-2026)

The orchestrator left them in this PR and not in an issue, because they are its defects.

1. **The rule was a list of names.** Now it looks at the compiled CSS (point 4). Each example the
   review saw pass has its case, and each gives red: `@max-3xs:`, `@max-sm:`, `@min-xs:`,
   `md:@max-3xs:`, `basis-xs`, `columns-xs`, `w-(--container-3xs)`, `ring-offset-2`,
   `outline-offset-2`, `w-[3cqw]`, `h-[10dvh]`, `mt-[2lh]` and `w-[5mm]`. `LITERAL_LENGTH` and
   `HAND_MEASURE` were deleted from `rules.test.ts`.
2. **`@cell-lg:` was not seen.** A container breakpoint with a name that is not of
   `cellBreakpointScale` gives red, although it generates nothing (`@cell-lg:block` and `@max-cell-xl:hidden`).
3. **The comparison script was not in the PR.** Now the temporary walk that keeps the box of
   each mini chart and the two scripts with `sharp` go whole in the body, and the
   README of the screenshots says that.

**`auto-fit` came back (27-Nov-2026).** Another change fixed the gate, which no longer takes `auto-fit` for an
isolated test. The cases of `apps/web/src/lib/theme-tailwind.test.ts` write again
`repeat(auto-fit,…)`, the form the widgets use: that is where the two lines of
`rules.test.ts` ended up. The expression of `theme-tinta.test.ts` asks again for `repeat(auto-fit,` in the
`.kpis` rule of the mockup.
