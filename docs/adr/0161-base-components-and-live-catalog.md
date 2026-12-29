# 0161. Base components live in `@mixto/ui`, with a live catalog and reference screenshots

Date: 2026-11-26. Status: in main, not reviewed. F2 task 25 (N3). It does not touch sensitive paths (the
command of `docs/templates/sensitive-routes.md` prints nothing).

## Decision

1. **A package of its own, `packages/ui`** (`@mixto/ui`), as the plan says: widgets cannot import the app.
   It does not know Next, next-intl or the database. No piece writes a text (they arrive translated) or a
   color (they come from the theme classes, ADR 0141). Tailwind reads them with `@source` in
   `globals.css`, and the app's rules against sizes, weights and layers written by hand also hold for the
   package (`theme-tailwind.test.ts`). `sources.test.ts` rejects a written color.
2. **A single list** (`catalog.ts`, `UI_CATALOG`): each component with what it exports, its variants and its
   states. The app's catalog is built from it and the tests compare: what the package exports with the
   list, and what is drawn with each variant and state, in es and en. The type of the samples requires one
   per entry.
3. **Dependencies** (approved by the orchestrator, 26-Nov-2026): `@radix-ui/react-dialog` 1.3.1 and
   `@radix-ui/react-tooltip` 1.4.1, from the same batch as `react-dropdown-menu` 2.2.1. Radix is already
   part of the plan (F0, ADR 0008). The browser's `<dialog>` was ruled out because, from how a native modal
   works, what is mounted in `body` (Radix menus and tooltips) would be left inert and underneath (not
   tested); and an accessible tooltip made by hand is fragile. The `<style>` tag with which the dialog
   locks scrolling carries the nonce (ADR 0058): a walk checks it, with the policy watcher green.
4. **Its own tabs.** `@radix-ui/react-tabs` 1.2.1 and its `react-roving-focus` put `style` on what is
   painted on the server (`outline: none` on the bar and `animation-duration` on the chosen panel, in its
   `dist/index.mjs`), and the content policy blocks it. A test checks that the catalog writes no `style`
   attribute when painted on the server.
5. **Checkbox, switch and selector are the browser's.** The checkbox and the switch are drawn with
   `appearance-none` so as not to paint system colors. The list that a `<select>` unfolds is drawn by the
   operating system and does not come from the theme.
6. **Waits without losing focus.** A loading button or switch does not use `disabled`: it carries
   `aria-disabled` and voids the click (the one made by Enter, Space and submitting a form). Pagination does
   the same at the ends. The loading selector is disabled.
7. **State catalog (D5):** `DataState`, with six states: loading, no data, error, truncated, no permission
   and stale data (the union of the assignment and the plan). Truncated and stale go with the data; the
   others take its place. The common texts are in `dataStates` (es and en), and `AppDataState` puts them.
   `StatePanel` is still the state of a whole screen.
8. **The catalog is drawn in the person's mode,** at `/w/[slug]/settings/appearance/components`, with the
   `appearance.edit` permission. It does not show the two modes at once, as that of values does: a dialog,
   a menu or a tooltip are mounted in `body`, outside a panel with `data-mx-scope`, and would come out with
   the mode of the page. Changing the mode from the account menu changes the whole catalog without
   reloading.
9. **No duplicates:** the app's classes for buttons, fields, tabs and menus now come from the package
   (`forms/classes.ts`, `tabs.ts`, `menu-parts.tsx` only name them). With that, the app's menus gain the
   floating shadow, and disabled fields, a dimmed background. The other screens are not moved to the
   components in this task.
10. **Visual test: reference screenshots** (`toHaveScreenshot`, without a new dependency), of each component
    and each open layer, in light and dark, on desktop and phone, in
    `apps/web/e2e/componentes.spec.ts-snapshots/` and `componentes-telefono.spec.ts-snapshots/`
    (`ls apps/web/e2e/componentes*-snapshots/*.png | wc -l` gives 96). Without a difference threshold of its
    own. Before looking, the theme's typeface is awaited and the page is loaded again, because with
    `font-display: optional` (ADR 0144) the first document may keep the fallback one. The sections are
    captured with a window 2600 px high and the section in the center: with the phone window, the fixed
    bottom bar came out in the middle of tall sections and covered what was behind.
11. **The tooltip opens on the next animation frame.** The library closes it with any scroll. On reaching
    with Tab a button out of view, the browser scrolls the page and the event arrives with the tooltip
    already open: whoever uses a keyboard did not see it. The browser dispatches scroll events before
    animation frames (HTML, "update the rendering"; here only the walk checks it, in Playwright's
    Chromium), so it is not a time-based wait. Since the library does not announce a close while it has not
    opened, the component cancels the pending opening if focus leaves or Escape is pressed. The walk «también
    si el Tab tiene que desplazar» goes red without this, on desktop and on phone. It assumes the page does
    not use smooth scrolling (`scroll-behavior: smooth`): with it, events would arrive in later frames and
    the tooltip would close, without losing any data.

## What is assumed, and what happens if it fails

- **That the screenshots are compared on macOS with Playwright's Chromium,** where the local control runs.
  The references are only for macOS (the orchestrator's decision, 26-Nov-2026). On Linux the walk goes red
  because they are missing: it is not skipped. When GitHub Actions is back they have to be generated (the
  orchestrator's issue). Another version of macOS or of the browser may move pixels: it goes red, and the
  references are regenerated with `--update-snapshots` looking at each difference.
- **That an intentional change of looks regenerates its screenshots** and they are looked at in the PR.
- None of this saves or touches data.

## Proposals: what the plan did not ask for

The button with an invisible border (`ghost`) and the icon-only one; the sheet from the bottom (D6 asks for
it for filters on phones); the variation badge with "what is good" per figure; the index of the catalog.

## For the tasks that follow

- **Task 9 (viewer):** use `AppDataState` for the states of a widget; the F1 error class goes in through
  `body` and the suggested action through `action`. The loading silhouette with the final size of the widget
  is not there: `DataState` draws a common silhouette.
- **Widgets (12 to 18):** they only import `@mixto/ui`; they receive the texts. A new component is added to
  `UI_CATALOG`, to the samples and to the screenshots.
- **Task 13:** the table primitives bring no fixed first column or cards (D4).
- **Task 22:** check with an automatic accessibility tool; here there is keyboard, names and roles, not that
  check.
- Move the app's screens to the components (today they use their classes).
- `h-tab` (ADR 0141) is still unused: tabs measure `h-control`, which today has the same value.
- The catalog does not show charts: they stay on their own screen (ADR 0142).

> **Note (2026-11-26, ADR 0166):** `AppDataState` also accepts an already translated `title`. The viewer
> uses it when what fails is the widget and not its data.

> **Note (2026-11-27, ADR 0182):** `DataState` accepts `fill`: the panel takes the space that whoever
> contains it gives instead of asking for its own. The viewer uses it in the cell of each widget, so the
> loading silhouette and the other panels measure what the grid gives the widget.

> **Note (2026-11-27, ADR 0184):** `DeltaBadge` asks for `tones` and writes on screen «mejor» or «peor» when
> the variation is good or bad: color alone did not say it (WCAG 1.4.1). The word each tone gets is given
> by `deltaToneWord`, which the variation of the widgets also uses.

> Note (27-Nov-2026): `@mixto/ui` now declares `@mixto/core`, only for `roundAsWritten` of
> `@mixto/core/format`, and so the variation badge decides with the number as it is written (ADR 0184,
> "Changes from the review", 3).
