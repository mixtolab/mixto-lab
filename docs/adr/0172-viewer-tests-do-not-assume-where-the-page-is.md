# 0172. The viewer walks do not assume where the page is

Phase and task: Fix

Date: 2026-11-26. Status: in main, not reviewed. Fix, on task 9 (ADR 0166).
It only changes walks: `apps/web/e2e/visor.ts`, `visor-telefono.spec.ts` and `visor.spec.ts`.

## What was happening

`visor-telefono.spec.ts` sometimes failed after `page.reload()`: "Tiendas listas", the first
widget, stayed at "Cargando datos" and the test did not find the "Norte" cell.

The cause is in the test, not in the viewer. Before reloading, the test went down to the last
widget. On reloading, the browser **goes back to where the page was** (scroll
restoration). On the test page that is the end, at some 2,164 px. The viewer neither draws nor
downloads the code of a widget until it comes near the screen, with a margin of half a screen
(ADR 0166, point 4). The first widget was at −2,016 px, outside that margin, and the test did not
go up before looking for it.

Whether the page goes back to the end or not depends on the order in which things arrive:

- **It passes** if, when the browser restores, the page still measures 874 px. The restoration is
  capped at 30 px (874 − 844) and the first widget is on screen.
- **It fails** if by then the page already measures its 3,102 px. The restoration takes it to the end.

Measured with a diagnostic walk that notes `scrollY`, the height, the `load` event and each
`scroll` after reloading (10 runs: 8 passed so, 2 failed so). In one of those that
passed, the scroll changed 8 ms after `load`. That is why one cannot count on the
restoration ending before `load`, or fix the test by scrolling after reloading.

**The viewer has no defect.** With the scripts delayed, the page always goes back to the end. There,
going up to each cell draws them all: 5 of 5, with "Tiendas listas" drawn. It is the behavior of
ADR 0166: what is far is drawn as it comes near.

## Decision

1. **To draw the page again in another language, the viewer walks use a new
   navigation (`page.goto(page.url())`), not `page.reload()`.** A new navigation does not restore the
   scroll: the page starts at the top. In 10 of 10 runs `scrollY` was 0, also when the
   page already measured 3,102 px on `load` arriving. What is tested is the language and not the reload, and the
   server draws again with the new cookie the same as on reloading.
2. **`comprobarEstados` looks at each cell with it on screen.** Before checking the state of a
   widget, it brings it into view (`scrollIntoViewIfNeeded`) and checks it there, as a
   person would. That way it does not depend on whoever calls it having walked the page before, or on where it is.
   The phone walk no longer walks the page before checking.

`history.scrollRestoration` is not turned off: it would hide what a real browser does. Nor was
any deadline raised.

## What is assumed, and what happens if it fails

- **That a new navigation does not restore the scroll.** It was measured with the Chromium of the
  walks: 10 of 10 with `goto` started at 0, and 5 of 5 also with the scripts delayed, which
  with `reload()` went back to the end 5 of 5. The commands and the diagnosis are in the PR. If
  a new version of the browser changed it, it would not give a fixed red: `comprobarEstados` goes up to
  each cell, so the failure would come back sometimes, only when the restoration arrives after
  the walk brought a cell into view. The signal would be that of this issue: a screenshot with the
  page at the end and a top cell at "Cargando datos". It only touches tests: no data is lost or
  corrupted.

## For the tasks that follow

- A walk that reloads a viewer page cannot assume the top part is seen. If
  what it tests is not the reload, a new navigation is better. If it is the reload, it has to go up
  to each cell before looking at it and count on the restoration possibly arriving after
  `load`.
- The walks of tasks 8, 10 and 12, which are going to draw more widgets, can use
  `comprobarEstados` or the same pattern: bring the cell into view and check it there.
