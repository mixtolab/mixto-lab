# 0191. The table widgets: the table and the ranking list

Phase and task: F2 · 13

Date: 2026-11-27. Status: in main, not reviewed. F2 task 13 (N3), first batch of
Tables (the internal record, "Objects"): the complete table and the ranking list. The pivot table
goes in a second PR, which closes another change. It touches no sensitive paths and adds no migrations. Outside
`packages/widget-table` and `packages/widget-ranking-list`, what changes is `pnpm-lock.yaml`, the texts
`widgets.table` and `widgets.rankingList`, the common piece (`packages/widgets-kit/src/bar.tsx`, point
6, and `check-menu.tsx`, point 9), the walks, the tables recipe of the feature map
(`.claude/skills/verify-mixto/features/pages.md`) and these documents.

## What is decided

### 1. Only what is visible is drawn

A table with scrolling draws a window of rows: those that are seen, plus a margin
(`OVERSCAN`, 12 rows per side) and a step of 6 rows (`WINDOW_STEP`) so as not to change the window on
each pixel. What is left above and below is taken up by two spacers.

- **The height of the spacer comes out of the theme row height, without `style` or a written measure.** It is an
  empty drawing (`<svg viewBox="0 0 1 n">`) of width `--mx-table-row-height`: the browser gives it
  `n` times that height. The widgets rule (ADR 0058 and 0186) forbids the `style` attribute and
  measures by hand, and a height in pixels computed in the component would be both things.
- **The same drawing, of 1 × 1, measures the row height** to know which row is due according to the
  scroll. The variable is not read and a number is not assumed.
- **A hidden row in the header fixes the width of each column:** it carries, without height and outside
  the reading, the widest cell of each column (`columnStats`: the number of largest size and the
  longest text). That way a column measures the same whichever row is drawn, and the table does not
  jitter on scrolling.
- **The zone goes without scroll anchoring** (`[overflow-anchor:none]`, `NO_SCROLL_ANCHOR` in
  `grid.tsx`). On scrolling, the window changes: the spacer above grows and the one below
  shrinks. Chromium and WebKit, on their own, move the zone so that the element that was seen (the
  spacer below) stays where it was: the zone jumps to the end and the row that is due is left millions
  of pixels out of place. It was the red of the relay: row 50,001 was 2,199,567 px above
  the header. Measured outside the app, with the same window built by hand
  (`node docs/brand/widgets/tablas/medir/ancla.mjs $PWD/apps/web chromium`, and `webkit`): with
  anchoring, `scrollTop` goes from 2,200,000 to 4,399,472 and the row is left at −2,199,472 px; without it, it
  stays at 2,200,000 and the row at 0, in both browsers. The spacer was not to blame: the
  svg of 49,988 rows measures 2,199,472 px, exactly 49,988 × 44, in both
  (`medir/svg.mjs`).
- **Why not a library of virtual rows:** those there are position each row with `style`
  (`transform` or `top`), which cannot be done here, and the table would stop being a `<table>` with
  header and footer fixed by CSS.

**What is assumed:** that each drawn row measures exactly the theme row height. If a row
measured more (content taller than the row), the window would shift: a row
different from the one due would be seen, never a data item changed or lost. It is not assumed blindly: the walk
`tablas.spec.ts` measures it in the browser (point 7).

### 2. Cap of 100,000 rows per stretch

The scrolling zone carries at most 100,000 rows (`MAX_WINDOW_ROWS`). With more, the table
paginates in stretches of that size, with the pagination of `@mixto/ui`.

**The maximum height of a box, measured:** 33,554,428 px in Chromium and in WebKit (a box of
34,000,000 px or more measures that; the svg stays at 33,554,432, which is 2²⁵). Command:
`node docs/brand/widgets/tablas/medir/svg.mjs $PWD/apps/web chromium` (and `webkit`, with Playwright's
WebKit: `pnpm --filter @mixto/web exec playwright install webkit`). Past that height the
spacer stops growing and the end of the table is not reached. The theme row height is 44 px
(comfortable) or 40 (compact) (`packages/core/src/theme-scales.ts`), so 100,000 rows are
4,400,000 px: an eighth part of the cap, and some 762,000 rows of 44 would fit. The cap is left at
100,000 because it is what the plan asks to walk and what was measured (below), not because the browser does not
give for more. It is of rows and not of pixels because the row height belongs to the theme.

### 3. The table on phone (D4)

By default, **one card per row** (`phone: "cards"`): the first column is the title of the
card and the others go as pairs of name and value, with text that breaks into lines. No
column is lost or cut, which is what D4 asks ("a table of 12 columns reads on phone
without losing data"). The cards go by pages and not in a zone with its own scrolling: on
a phone the page already scrolls, and a zone inside another traps the finger.

The option `phone: "pinned"` leaves the table, with the first column fixed. It serves when comparing
rows matters more than reading a whole one.

The phone is detected with the theme's `md` breakpoint (a mark with `hidden md:block` that
the component reads), not with a written width.

### 4. The widget does not add

The totals, the subtotals of the groups and the sparkline of each row arrive from the server through
the additional shapes `totals`, `groups` and `trend`, and are matched with the columns **by
name**. The reason: the widget may have a cut or paginated result, and a total added in the
browser over what arrived would be a false number. Besides, adding decimals with `Number` loses
figures, and the rule is that a value is written as it arrived.

### 5. Fixed columns: only the first

`pinFirst` fixes the first column. Fixing several asks for knowing the width of each one to shift the
next, and that is a measure written in the component. It stays as an idea (below).

### 6. The bar moves to the common piece

The bar of a value against the largest of its group is used by the bar cell of the table and each
line of the ranking list. By the rule of ADR 0184 (what a second widget uses goes to the
piece, it is not copied) it lives in `@mixto/widgets-kit/bar`: `Bar`, `barShare`, `maxAbsOf` and
`ACCENT_FILL`, with its test (`bar.test.tsx`).

### 7. The image in the cell does not come in this PR

The F2 catalog names the image inside the cell. The content policy only leaves
`img-src 'self' data:` (`apps/web/src/lib/security-headers.ts`, sensitive path), so an image
from another origin does not load. Decision of the orchestrator (27-Nov-2026): the policy is not opened. The
images that come in the data will be loaded through an app route that brings them from the server
(with its own review). When another change enters main, the table adds `display: "image"`.

### 8. The ranking list

`packages/widget-ranking-list`: one row of the result per line, **in the order it arrives**
(the order and the limit belong to the data shape, not to the widget), with its place, its name, its value,
the bar against the largest of those shown and the variation against the `against` slot.

| Option                             | Default                                        | Why                                                                                                   |
| ---------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `limit`                            | 10                                             | What is read at a glance; from 3 to 50. What goes over the cap is said ("Y 3 más que no se muestran") |
| `format`, `decimals`, `abbreviate` | those of the column, abbreviate from a million | Same as the indicators (ADR 0173)                                                                     |
| `showPosition`                     | yes                                            | The place is what makes a ranking out of a list                                                       |
| `showBar`                          | yes                                            | It compares at a glance; the value always goes written beside it                                      |
| `showChange`                       | yes                                            | It is only seen if the `against` slot brings something to compare with                                |
| `goodWhen`                         | going up                                       | Same as the indicators                                                                                |
| `accent`                           | `chart1`                                       | Within the theme palette, never a free color                                                          |

The row of the "rest" (`restRow`) does not compete: it goes at the end, without place or bar, and does not count for the
largest.

### 9. The column menu is a real menu, not a `<details>`

The first version of "Columnas" was a `<details>` with checkboxes. It worked with the mouse, but it did not
close with Escape or with a click outside, it stayed open on top of the table and did not return the
focus to the button: it does not meet the Accessibility criterion of F2. Besides it covered the table: in
`verify-mixto` (28-Nov, evidence `2026-11-28T14-50-12-594Z-ADSE4e`, step 55), with "Columnas"
open, the click on the header "Venta" to sort did not arrive, because the list of checkboxes
was on top of the button. The task thread changed it on pausing (28-Nov) and the relay
finished it, instead of discarding it:

- **`CheckMenu` in `@mixto/widgets-kit/check-menu`**: the same Radix menu as `Menu` in
  `@mixto/ui` (`@radix-ui/react-dropdown-menu` 2.2.1, the version the repo already uses: no new external
  package comes in, only the line of the package in `pnpm-lock.yaml`), with `CheckboxItem`
  (`role="menuitemcheckbox"`). It is walked with the arrows, closed with Escape or with a click
  outside and returns the focus. Checking does not close it, to change several in a row.
- **It goes in the common piece and not in `@mixto/ui`** because the task does not touch `@mixto/ui` (the
  done condition of the assignment); if another screen asks for it, it moves to `@mixto/ui` next to `Menu`.
- **The last column in sight still cannot be hidden** (disabled checkbox, which the keyboard
  skips).
- **Test:** `tablas.spec.ts`, «el menú de columnas…» (mouse, keyboard, Escape, focus, click outside
  and the disabled checkbox). That of `component.test.tsx` only sees the button: the closed menu is not
  drawn on the server. **The guard, tested:** with `onSelect={() => undefined}` (checking closes the
  menu), built with `MIXTO_BUILD_TEST_WIDGETS=1 pnpm build` and
  `~/.mixto/e2e-con-turno.sh e2e/tablas.spec.ts -g "menú de columnas"`, it gives red on line 143:
  the second click does not find the checkbox "Tickets". With the guard, green 5 of 5
  (`--repeat-each=5`).

## What was measured

Command, in both cases: `MIXTO_BUILD_TEST_WIDGETS=1 pnpm build` and
`~/.mixto/e2e-con-turno.sh e2e/tablas.spec.ts e2e/tablas-telefono.spec.ts` (the walks print
the `MEDIDA` lines). Playwright's Chromium, M1 Pro, factory theme, 100,000 invented rows
(`fuenteDeTablas`). Desktop at 1280 × 720; phone at 390 × 844. The times go from the action
to the frame in which what is expected is already drawn (`tiempoHasta`, `apps/web/e2e/tablas.ts`).
They are only measured: no test compares them against a deadline.

| What                                                    | Desktop (2 runs) | Phone (3 runs)          |
| ------------------------------------------------------- | ---------------- | ----------------------- |
| Jumping to row 50,001 (table with scrolling)            | 21.6 and 28.0 ms | 4.9 to 17.8 ms          |
| Frame on scrolling 6 rows per frame, 120 frames: median | 16.4 and 16.7 ms | 15.5 to 16.7 ms         |
| The same, the worst frame                               | 24.3 and 29.3 ms | 24.1 to 25.1 ms         |
| Sorting 100,000 rows by a click on the header           | 23.4 and 24.6 ms | 27.2 to 34.9 ms (fixed) |
| Sorting 100,000 cards from "Ordenar por"                | —                | 22.1 to 30.9 ms         |
| Going to the next page of cards                         | —                | 1.5 to 3.6 ms           |

On phone the scrolling is measured in the table with the
first column fixed (`phone: "pinned"`): with cards there is no zone of its own, one goes by pages.

- **Each row measures the theme height:** 44 px, and 29 rows of 100,000 are drawn on desktop. The
  total height of the zone is 4,400,045 px: 100,000 × 44 plus the header and half a pixel of border.
- **The spacer below measures 0.5 px more than its rows,** only once: the half line of the border
  that joins it to the last drawn row (collapsed borders). With a spacer above, the row that is due
  is shifted exactly what that spacer measures in excess (`sobraArriba`), less than a pixel;
  the walk compares it exactly.
- **The window does not shift:** halfway, row 50,001 is under the header, and in the 120
  frames of continuous scrolling the row that was due was in its place in all of them (`corridas` = 0).
  Without the guard of point 1 (`NO_SCROLL_ANCHOR` empty, the app built again), the walks
  give red (see "The guard, tested").
- **A frame of some 16 ms of median is the rhythm of the screen** (60 per second): the table does not
  slow it. The worst, 24 to 29 ms, is one frame lost out of 120.

### The guard, tested

With `NO_SCROLL_ANCHOR` empty in `grid.tsx`:

- `pnpm --filter @mixto/widget-table test`: 1 of 32 in red, «con 100.000 filas dibuja solo las
  primeras y deja el resto en un espaciador» (the assertion of the class).
- With the app built that way (`MIXTO_BUILD_TEST_WIDGETS=1 pnpm build`) and
  `~/.mixto/e2e-con-turno.sh e2e/tablas.spec.ts e2e/tablas-telefono.spec.ts`: 2 of 4 in red, the
  two of 100,000 rows (desktop and phone), in «la fila 50.001 llega justo bajo el
  encabezado». The other two do not scroll.

With the guard back, 32 of 32 and 4 of 4.

## Lint suppression

`packages/widget-table/src/grid.tsx` carries a `biome-ignore lint/a11y/noNoninteractiveTabindex`:
the scrolling zone has `tabIndex={0}` so that it can be walked with the keyboard. It is the
same suppression, with the same reason, as that of the `Table` of `@mixto/ui`.

## For the tasks that follow

- **A widget with many rows** copies the window of `grid.tsx` and `rowWindow` (`rows.ts`). If a
  second widget needs it (the pivot table of another change), it moves to `@mixto/widgets-kit`.
- **The bar** of a value: `@mixto/widgets-kit/bar`.
- **Ideas, not defects:** fixing more than one column; the image in the cell; the row height
  of the Tinta mockup (`values.md`: `tableRowHeight` + 12), which the table today does not use: it uses the
  theme row height as it is, like the `Table` of `@mixto/ui`.
