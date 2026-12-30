# 0161. Base components live in `@mixto/ui`, with a live catalog and reference screenshots

Phase and task: F2 · 25

Date: 2026-11-26. Status: in main, not reviewed. F2 task 25 (N3). No sensitive paths
(`docs/templates/sensitive-routes.md`'s command prints nothing).

## Decision

1. **Its own package, `packages/ui`** (`@mixto/ui`), as planned: widgets cannot import the app. It knows
   nothing of Next, next-intl or the database. No component writes text (it arrives translated) or color
   (theme classes, ADR 0141). Tailwind reads them via `@source` in `globals.css`, and the app's rules
   against hand-written sizes, weights and layers apply to the package too (`theme-tailwind.test.ts`).
   `sources.test.ts` rejects written colors.
2. **A single list** (`catalog.ts`, `UI_CATALOG`): each component with its exports, variants and states.
   The app catalog is built from it and tests compare package exports against the list, and rendering of
   each variant and state, in es and en. The sample type requires one per entry.
3. **Dependencies** (approved by the orchestrator, 26-Nov-2026): `@radix-ui/react-dialog` 1.3.1 and
   `@radix-ui/react-tooltip` 1.4.1, from the same release batch as `react-dropdown-menu` 2.2.1. Radix is
   already in the plan (F0, ADR 0008). The native `<dialog>` was rejected because a native modal would
   leave `body`-mounted content (Radix menus and tooltips) inert and underneath (untested); and a
   hand-built accessible tooltip is fragile. The dialog's scroll-lock `<style>` carries the nonce (ADR
   0058): a walkthrough checks it, policy watcher green.
4. **Its own tabs.** `@radix-ui/react-tabs` 1.2.1 and its `react-roving-focus` put `style` on
   server-rendered output (`outline: none` on the bar, `animation-duration` on the selected panel, in
   its `dist/index.mjs`), which the content policy blocks. A test checks the server-rendered catalog
   writes no `style` attribute.
5. **Checkbox, switch and select are native.** Checkbox and switch use `appearance-none` to avoid system
   colors. A `<select>`'s dropdown list is drawn by the OS, outside the theme.
6. **Waiting without losing focus.** Loading buttons and switches use no `disabled`: they set
   `aria-disabled` and void clicks (including Enter, Space and form submit). Pagination does the same at
   its ends. A loading select is disabled.
7. **State catalog (D5):** `DataState`, with six states: loading, empty, error, truncated, no permission
   and stale (the union of assignment and plan). Truncated and stale accompany data; the others replace
   it. Common texts are in `dataStates` (es and en), supplied by `AppDataState`. `StatePanel` remains
   the whole-screen state.
8. **The catalog renders in the user's mode,** at `/w/[slug]/settings/appearance/components`, requiring
   `appearance.edit`. Unlike the values catalog it does not show both modes: dialogs, menus and tooltips
   mount in `body`, outside `data-mx-scope` panels, and would take the page's mode. Switching mode in
   the account menu updates the whole catalog without reload.
9. **No duplicates:** the app's button, field, tab and menu classes now come from the package
   (`forms/classes.ts`, `tabs.ts`, `menu-parts.tsx` only name them). So app menus gain the floating
   shadow and disabled fields a dimmed background. Other screens are not migrated in this task.
10. **Visual test: reference screenshots** (`toHaveScreenshot`, without a new dependency), of each
    component and open layer, light and dark, desktop and phone, in
    `apps/web/e2e/componentes.spec.ts-snapshots/` and `componentes-telefono.spec.ts-snapshots/`
    (`ls apps/web/e2e/componentes*-snapshots/*.png | wc -l` gives 96). No custom diff threshold. Before
    capturing, the theme typeface is awaited and the page reloaded, since with `font-display: optional`
    (ADR 0144) the first document may keep the fallback. Sections are captured in a 2600 px-high window
    with the section centered: in the phone window, the fixed bottom bar appeared mid-section on tall
    ones, covering content.
11. **The tooltip opens on the next animation frame.** The library closes it on any scroll. Tabbing to
    an offscreen button makes the browser scroll, and the event arrives with the tooltip already open:
    keyboard users never saw it. Browsers dispatch scroll events before animation frames (HTML, "update
    the rendering"; here checked only by the walkthrough, in Playwright's Chromium), so this is not a
    time-based wait. Since the library announces no close before opening, the component cancels the
    pending open if focus leaves or Escape is pressed. The walkthrough «también si el Tab tiene que
    desplazar» goes red without this, desktop and phone. It assumes no smooth scrolling
    (`scroll-behavior: smooth`): with it, events would arrive in later frames and close the tooltip,
    losing no data.

## What is assumed, and what happens if it fails

- **That screenshots are compared on macOS with Playwright's Chromium,** where local checks run.
  References are macOS-only (orchestrator's decision, 26-Nov-2026). On Linux the walkthrough goes red
  for missing references, not skipped. When GitHub Actions returns they must be generated
  (orchestrator's issue). Another macOS or browser version may shift pixels: red, then regenerate with
  `--update-snapshots`, reviewing each diff.
- **That intentional visual changes regenerate their screenshots**, reviewed in the PR.
- None of this saves or touches data.

## Proposals: what the plan did not ask for

The borderless button (`ghost`) and icon-only button; the bottom sheet (D6 requires it for phone
filters); the delta badge with per-figure "what is good"; the catalog index.

## For the tasks that follow

- **Task 9 (viewer):** use `AppDataState` for widget states; the F1 error class goes in `body`, the
  suggested action in `action`. No widget-sized loading skeleton yet: `DataState` draws a generic one.
- **Widgets (12 to 18):** they import only `@mixto/ui` and receive texts. A new component goes into
  `UI_CATALOG`, samples and screenshots.
- **Task 13:** table primitives have no pinned first column or cards (D4).
- **Task 22:** check with an automated accessibility tool; here keyboard, names and roles are covered,
  not that check.
- Migrate app screens to the components (they currently use their classes).
- `h-tab` (ADR 0141) is still unused: tabs use `h-control`, currently the same value.
- The catalog shows no charts: they stay on their own screen (ADR 0142).

> **Note (2026-11-26, ADR 0166):** `AppDataState` also accepts a pre-translated `title`. The viewer uses
> it when the widget, not its data, fails.

> **Note (2026-11-27, ADR 0182):** `DataState` accepts `fill`: the panel takes its container's space
> instead of its own. The viewer uses it in each widget cell, so skeleton and other panels measure what
> the grid gives.

> **Note (2026-11-27, ADR 0184):** `DeltaBadge` requires `tones` and shows «mejor» or «peor» when the
> variation is good or bad: color alone did not convey it (WCAG 1.4.1). `deltaToneWord` gives each
> tone's word, also used by widgets' variations.

> Note (27-Nov-2026): `@mixto/ui` now declares `@mixto/core`, only for `@mixto/core/format`'s
> `roundAsWritten`, so the delta badge decides using the number as displayed (ADR 0184, "Changes from
> the review", 3).
