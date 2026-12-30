# 0166. The page viewer: widgets from the installation, states, isolation and data in parts

Phase and task: F2 · 9

Date: 2026-11-26. Status: accepted, reviewed. F2 task 9 (N3). Touches sensitive paths
(`packages/widgets/src/`, `.pnpmfile.cjs`, `scripts/connectors-installed.cjs`,
`scripts/generate-connectors.mjs`): own review before merging.

## What was missing

Nothing drew the page document (0151), widget contract (0157) or saved pages (0159). `getPageDeps` built
an empty registry, so no page with widgets could publish.

## Decision

### 1. The widget registry comes from the installation (the pattern of 0081)

- **A widget is `packages/widget-<tipo>`**, with the name `@mixto/widget-<tipo>`, exporting the
  definition from `.` (`export const widget`) and its loader from `./client` (`export const load`), the
  same function the definition uses. The rule is in `scripts/connectors-installed.cjs` (`findWidgets`),
  next to the one for connectors. `.pnpmfile.cjs` adds them to the app, `check-deps` applies 0094's
  `src/` rule and forbids depending on other widgets or connectors, and
  `scripts/generate-connectors.mjs` writes two uncommitted files:
  `apps/web/src/widgets-generated/server.ts` and `client.ts`. Their own folder because 0081's
  atomic-replacement test requires nothing else beside the connector registry. No `turbo.json` change:
  the app's `conectores` task already runs the generator, whose inputs include rule, generator and
  package code.
- **Type and origin come from the folder.** The definition must declare its folder's type; `widget-x-…`
  is external, others catalog. No other field can say so. A nonconforming package (no `widget`, other
  type, other loader) stops the registry, naming each (`apps/web/src/server/widgets.ts`).
- **What is assumed:** that everything in `packages/` is repo-reviewed code. Folders do not stop someone
  with repo access naming their package `widget-medidor`. Once third-party widgets are installable (F6),
  the installer must supply the origin, not the package.
- **The done condition** ("adding one only changes its folder and the lockfile") is tested by
  `scripts/create-widget.test.mjs` in a throwaway copy: adds a widget, compares all file contents before
  and after, and requires only `pnpm-lock.yaml` changing outside its folder, the app compiling and its
  registry listing it.

### 2. Test widgets only get into a test build, and only exist with `ENABLE_TEST_WIDGETS=1`

Walkthroughs and `verify-mixto` need, in the built app, a widget failing on draw and another drawing
rows. `packages/widget-x-mixto-prueba-rota` and `-valor` carry `mixto.testOnly: true` (only in
`widget-x-…`; a non-boolean value stops the registry). Two keys, both needed:

- **At build time, `MIXTO_BUILD_TEST_WIDGETS=1`.** Without it, the generator
  (`scripts/generate-connectors.mjs`, `widgetsForBuild`) does not write them into the server registry or
  browser loader map, and `apps/web/next.config.ts` omits them from `transpilePackages`
  (`testWidgetsLeftOut`), so not even their names remain in the build's saved config. Their code stays
  out. Any value but `1`, `0` or empty stops the build. The rule lives in
  `scripts/connectors-installed.cjs`, beside what a widget is. Declared in turbo `env`
  (`apps/web/turbo.json`) for generator tasks. Only walkthrough builds set it: the CI `flows` job and
  the build step of the local control. The image (`deploy/server/Dockerfile`) builds with `0`,
  serverless deployments without it.
- **At run time, `ENABLE_TEST_WIDGETS=1`.** The server registers build-included ones only with this
  variable (documented in `docs/installation.md`, "Test widgets"). Without it, publishing one answers
  `unknown_widget_type`, the viewer does not draw it and the data endpoint requests nothing for it.

With the build key off, the runtime key shows nothing: nothing to register.

**Tested by:**

- `scripts/widgets-installed.test.mjs`: what is included per the build variable.
- `scripts/test-widgets-in-build.mjs`: checks a build (chunks, loader map, `.nft.json` traces, packages)
  and fails on any trace. The CI `build` job runs it on `apps/web/.next`, as does the `Dockerfile`
  before continuing the image.
- The image test: starts the app with `ENABLE_TEST_WIDGETS=1`, checks a test widget cannot be published
  and inspects the whole image folder.

Walkthroughs run on a test-widget build; the image builds separately with its own
`pnpm --filter @mixto/web build`. There was never a single build. The difference is what the generator
sets: the two test packages, their registry lines and chunks. Their component is a separate chunk
downloaded only if a page draws it.

### 3. What the component receives (`packages/widgets/src/view.ts`)

`WidgetViewProps`: `id`, `type`, `options` (resolved, with defaults), `data` (`main` and `extra`, or
`null`), `locale` (screen language), `format` and `areas` (each container area's content, already
rendered). Leaves 0157's widget contract unchanged: it deferred this to this task. The result is the
shape engine's `ShapedResult`; an assignment in `lib/viewer/pieces.test.ts` stops compiling if it
changes. Period comparison (task 7, not yet in main) is not in `WidgetData`: whoever draws it first adds
it (tasks 8 and 12), with task 7's shape.

**Format (ADR 0164).** Values arrive as transported and are written by the single function, never a
custom one. The viewer passes **only data**, in `format`:

- `environment`: the **workspace's** language, time zone, currency and week start. The server screen
  reads them (`p/[page]/page.tsx`), sent down as plain data. The function ignores week start today (it
  writes no weeks): it serves widgets grouping or drawing weeks.
- `reasonText`: text for unwritable values, from `format.reasons` keys in the screen language. Widget
  packages lack the app catalog.

The function **ships with each type's code**: components import `@mixto/core/format` and build a
formatter with `tolerantFormatter(format.environment)`. With a zone unknown to the browser it continues
zoneless instead of throwing (0164, point 3; throwing would make the error boundary report every data
widget broken). One function per column, not per cell. Each column's format comes from `resolveFormat`
with `type`, `format` and `decimals`, which `WidgetColumn` adds as **optional**: the dataset's column
settings (0038). The shape engine's `ShapedColumn` lacks them today, so until task 8 sends them, type
rules.

For that, `packages/core/src/format.ts` is a **leaf**: no runtime imports, published alone as
`@mixto/core/format`. `DATASET_COLUMN_MAX_DECIMALS` moved into it from `datasets.ts` (`@mixto/core`
still exports it) and `tolerantFormatter` from the app's `lib/format.ts`, unimportable by packages.
`format-leaf.test.ts` goes red if the leaf gains a runtime import.

`preparePageWidgets` is `validatePageWidgets` per widget: publishing requires the whole page, drawing
does not. A widget with a missing type, failing options, failed conversion or throwing check comes out
`unavailable`, the others ready. This settles what 0157 left to the viewer ("it shows it as an error or
isolates it"): isolated and logged server side.

### 4. The page and the grid

- `/w/[slug]/p/[dirección]` draws the published version. `server/page-viewer.ts` looks up the slug in
  the workspace (bypassing the 500-item list) and uses `getPage`, which decides visibility: non-editors
  cannot tell unpublished from nonexistent; editors see it lacks publication. Hidden pages get the "not
  found" screen with **status 200**, not 404: the response is already streaming under
  `w/[slug]/loading.tsx` when the page finds out. The reader walkthrough checks what matters:
  unpublished and nonexistent give the same status, title and text, and neither page title nor name
  travels in the response.
- The model sent to the browser carries no dataset, parameter or filter ids.
- **`visibleWhen`** resolves server side: hidden content neither travels nor requests data. Group
  conditions never match (no groups yet, F3). Variables are checked against defaults until task 10.
- A 12-column grid. Per-breakpoint positions go in a nonced `<style>` (the `style` attribute is blocked,
  0058); tablet from `breakpointScale.md`, desktop from `lg`, the only list. Cells set row height
  (`min-height` in spacing-scale steps), so skeletons have final size and empty rows collapse.
- Containers draw children by area (up to 10 levels). A container that cannot be drawn still shows its
  children below its error.
- Off-screen widgets load code only when near (`IntersectionObserver`, half-screen margin). Printing
  draws all.

### 5. States and isolation

Every state comes from `AppDataState` (D5): loading, empty (main shape without rows), error (action per
F1 class), no permission, incomplete (some shape truncated) and stale (a `stale` part). Widgets
requesting no data skip data states, though they show the skeleton while code downloads. Each component
has its own error boundary; throws stay in its cell with «Intentar de nuevo», retried on new data.
Widget-own failures (draw crash, missing type, code not arriving) use the catalog error state with its
own title, «No se pudo mostrar este widget»: the common title speaks of data failing to load, which did
not happen (seen while using the app).

### 6. How it asks for and receives the data (what task 8 fulfills)

Types and parsing in `lib/viewer/protocol.ts`.

- **One request** per open page: `POST /api/w/[slug]/pages/[pageId]/data` with
  `{ protocol: 1, versionId, variables, widgets }`. `widgets`: all visible data-requesting ones,
  deduplicated. Never links or filters. `variables` is `{}` today (task 10). A widget's «Intentar de
  nuevo» requests only that one.
- **Response:** `200` `application/x-ndjson`, one part per line, any order, each as soon as ready. Empty
  lines are ignored and keep the response alive.
  - `{ widget, status: "ok", data: { main, extra }, stale? }`. Each shape is a `WidgetResult`.
  - `{ widget, status: "error", code, sourceClass? }`: `code` of `AppError`; `sourceClass`, the F1
    class, source of the suggested-action text. **Errors are per widget:** a failing dataset does not
    cut the response.
  - `{ widget, status: "forbidden" }`.
  - **Cut result:** `truncated: true` in the shape; the viewer says so beside the data.
  - **Old while new loads:** `stale: true`, followed by another part for that widget. The last wins.
- **What does not arrive:** if the response closes without a widget's part, it stays in error
  (`missing`); if only the old arrived, it keeps showing it as stale. Parts for unrequested widgets are
  ignored. A malformed line or one over 16 MiB stops reading. `401`/`403`: no permission; `409`: "the
  page changed", with reload; other statuses: error.
- **Timeouts:** the viewer aborts after **120 s without bytes** or **600 s total** (`data-source.ts`).
  Queries may queue longer than 120 s: the route must send empty lines while working (e.g. every 15 s).
  A cut response loses nothing: the widget offers retry. However it finishes, the viewer aborts the
  request: non-200 unread bodies left it open (seen while using the app).
- **Concurrent responses** (retry while the first is open): each widget only accepts parts from its
  latest request (`data-controller.ts`).
- **Server entry point, already written:** `openPageData` and `servePageData` (`server/page-viewer.ts`).
  Task 8's route goes through it. Before reading data it requires the requester to see the page and it
  to be published (`not_found`, also for editors on drafts), `versionId` to be the published one
  (`conflict`, `stale_page_version`) and each requested widget to belong to that version, have data and
  be visible to the person (`validation_failed`, `unknown_widget`). `servePageData` also only emits
  parts for requested widgets. Task 8 writes the provider (`PageDataProvider`), route, `encodePart` and
  empty lines.

### 7. The code of each type and the weight

Components load via the contract's `load` only when a page draws them (`lib/component-loader.ts`): one
shared load per type, capped at **20 s**, failures not cached. Memory holds at most one entry per
installed type.

**Weight.** "Initial load" is all scripts downloaded until the page is drawn, excluding widget chunks,
gzipped (without chart libraries, unused by any widget yet). Reproduce from the root:

```sh
pnpm build && ~/.mixto/e2e-con-turno.sh visor.spec.ts -g "carga inicial"
```

(off this machine, `pnpm --filter @mixto/web test:e2e visor.spec.ts -g "carga inicial"`). The
walkthrough uses the built app: without `pnpm build` it measures the previous one. It prints the figure
and fails at 200,000 bytes. With this change, task 11 merged, it printed **169.3 kB** (13 scripts; 165.4
kB for the 11 the HTML requests). Removed from the shell to meet budget:

- `browser-setup.tsx` (root layout) imported Zod only to set `jitless`: every screen downloaded it. Now
  it writes into `globalThis.__zod_globalConfig` (`lib/zod-jitless.ts`), which Zod reads;
  `zod-jitless.test.ts` checks it against the installed Zod.
- `user-menu.tsx` imported modes from `lib/theme-css.ts`, dragging in `@mixto/core`: they moved to
  `lib/mode.ts`.
- With task 11 the shell mounts `ChartFormatProvider`, whose file pulled in the `@mixto/core` barrel and
  Zod: merging alone made the walkthrough print **216.9 kB**, red. The provider now lives in
  `chart-format-provider.tsx`, importing only types from the leaf; `useChartValues` stays in
  `chart-format.tsx`, downloaded with charts.
- The chart theme and row height providers imported values from `core`: split into
  `chart-theme-provider.tsx` and `table-row-height-provider.tsx`.
- `@mixto/ui` declares `sideEffects: false`, so the unused dialog and tooltip no longer ship.
- **Shell menus (account and workspace) load on use.** Everything using Radix's menu lives in
  `components/shell/shell-menus.tsx`, requested only by `lazy-menu.tsx`: when pointer or focus
  approaches, and on activation. Until then a placeholder button with the same name and `aria-haspopup`;
  when code arrives it is swapped for the already-open Radix menu, which returns focus to the button on
  close. If the keyboard moves away first, it does not open over them. `createComponentLoader` caps
  loading at 20 s. If it fails (real case: a tab opened before a deployment), this is said and
  **reload** offered, since «Salir» and «Cuenta» exist only in that menu. The layout passes data to the
  shell (`accountHref`), not elements: `AccountItem` and `SignOutItem` as server elements pulled Radix
  into the initial load. The weight walkthrough fails if any viewer script contains
  `data-radix-menu-content`, and another covers keyboard and failure with reload.
- On first keyboard open, focus stays on the menu and the first down arrow goes to the first option
  (Radix did not see the opening key).

## What is assumed, and what happens if it fails

- **That each conversion round removes at least one.** `preparePageWidgets` repeats until the converted
  page passes. Each unfinished round has a problem, and `culprits` assigns each at least one converted
  widget, which stops being converted, so N widgets need at most N+1 rounds. With real data the cap is
  not exhausted. The remaining guard (unconverted is not drawn) covers `culprits` breaking this;
  `view-round-limit.test.ts` builds that case by replacing it.

- **That a component does not get stuck in an endless loop.** The browser is single-threaded: that
  freezes the tab, beyond any error boundary. Each widget's review guards it. No data lost or corrupted.
- **That Zod keeps reading `__zod_globalConfig`** (4.6.7, pinned). If a new version changes it,
  `zod-jitless.test.ts` goes red; if it happened anyway, the content policy would block the attempt and
  the walkthroughs' watcher would see it. No data touched.
- **That `IntersectionObserver` exists**; without it, everything draws at once.

## Proposals: what the plan did not ask for

`ENABLE_TEST_WIDGETS`; the `openPageData`/`servePageData` entry point; broken containers' children
staying visible; the 20, 120 and 600 s deadlines. Also the widget error's own title: `AppDataState`
accepts `title`, as it already did `body`; state and rendering remain the catalog's (D5).

## For the tasks that follow

- **Task 8:** see point 6. `DATA_SOURCE_CLASSES` mirrors `SOURCE_ERROR_CLASSES`; a test compares. Add
  the route to the route permission recipes.
- **Task 10:** `PageViewer` passes `variables: {}`; `visibleWhen` uses defaults server side
  (`lib/viewer/visibility.ts`). **Weight:** the «carga inicial» walkthrough fails at 200 kB; anything
  adding browser code watches it, and what drawing does not need loads on use (like shell menus).
- **Format (task 8):** send in each `WidgetColumn` the dataset column's `format` and `decimals` when the
  result column keeps its meaning (a grouping or sum of an amount is still an amount; a count is not).
  Without them amounts show as plain numbers.
- **Format (widgets):** import from `@mixto/core/format`, never the `@mixto/core` barrel in browser code
  (it brings Zod); `tolerantFormatter(format.environment)`, `resolveFormat` per column and
  `format.reasonText`. The `component.test.ts` of the value test widget is the test example. The viewer
  formats nothing.
- **Widgets (12 to 18):** a `widget-<tipo>` package with `zod`, `./client` (starting with
  `"use client"`; see "Changes from the review") and its test with `checkWidgetContract`. Components do
  not draw states. `globals.css` picks up Tailwind classes via `packages/widget-*/src/**/*`. A pattern
  ending at the folder picks up nothing (`lib/viewer/widget-styles.test.ts`, which compiles that line,
  checks it).
- **Sensitive paths (proposal for whoever looks after `docs/templates`):** `packages/widget-*/src/` runs
  in browser and server and is not listed.
- **In the rationale but in no other change:** auto refresh, print view (today all just draw on print),
  a per-widget menu and age notice, draft preview (task 21), a page list and its navigation link.

## Changes from the review

Reviewed by: Opus 5.5, high (26-Nov-2026). Two failures, both seen with a red walkthrough before the
fix.

- **A suspending widget took the whole page.** The component had no own `Suspense` boundary: if it
  suspended (a never-resolving promise, its own `lazy`, a `use` of data), React used the route's
  (`w/[slug]/loading.tsx`) and the whole page reverted to the skeleton, title and healthy widgets
  included; forever with a never-resolving promise. Now each cell wraps its component in `Suspense`,
  inside its error boundary: the suspended one shows "loading" in its cell, others continue. A suspended
  container's children are in its areas, so they wait with it, as during code download.
- **A widget with state or effects failed to build, or entered the initial load.** The definition
  carries `load` (0157), so the server reaches `./client` and, through its `import()`, compiled the
  component too. One using `useState` or `useEffect` breaks the build ("importing a module that depends
  on `useEffect` into a React Server Component module"); marked `"use client"`, the component becomes a
  route client reference and its chunk ships in the viewer HTML's scripts before the cell is near
  (measured on a page using that type). The two test widgets missed it, being stateless. The client
  boundary belongs in `./client`: `findWidgets` requires it to start with `"use client"`
  (`scripts/widgets-installed.test.mjs`), so the server stops there and the component downloads only to
  the browser, and only when a page draws it.
- **The broken test widget** adds `modo` (`dibujo`, the factory value; `espera`, `efecto` and `bucle`).
  The walkthrough «un widget que se suspende para siempre, lanza en un efecto o dibuja sin fin no se
  lleva la página» uses them; since `efecto` and `bucle` are stateful, the weight walkthrough now covers
  a stateful widget.
- **Test widget code shipped in the image.** Point 2 had justified it with "a single build", but the
  image builds with its own `pnpm --filter @mixto/web build`, and serverless deployers build themselves.
  The generator omits them unless `MIXTO_BUILD_TEST_WIDGETS=1`, as point 2 now says. With the earlier
  code, the build checker and image test went red.
- **A non-boolean `mixto.testOnly` read as "no".** With the string `"true"`, the test widget registered
  as normal, without `ENABLE_TEST_WIDGETS`. Now it stops the registry
  (`scripts/widgets-installed.test.mjs`).

> **Note (2026-11-27, ADR 0182):** point 4 said that with the cell's `min-height` "the loading
> silhouette already has the final size". Not true: the state panel asked for its own height and the
> cell grew to it. Since ADR 0182 the panel fills the cell, which measures the same loading, empty,
> errored and with data.

## Note of 2026-11-26: what task 10 changed (ADR 0178)

- The viewer no longer sends `variables: {}`: it sends each variable's value, rechecked by
  `openPageData` against the published version.
- `visibleWhen` is checked against the values being viewed, not defaults.
- Changing a variable refetches only widgets whose data use it.

## Note of 27-Nov-2026 (ADR 0183)

The batch data route exists (task 8): provider `server/page-data.ts`, route
`app/api/w/[slug]/pages/[pageId]/data/route.ts`, with an empty line every 15 s. Each `WidgetColumn`
carries the dataset column's `format` and `decimals` when the column keeps its meaning (ADR 0183, point
7). `visor.spec.ts` still uses the in-browser test source; `visor-por-partes.spec.ts` and
`visor-por-partes-telefono.spec.ts` walk the real route.

## Note of 27-Nov-2026 (ADR 0194)

`chart-theme-provider.tsx` has left the app: the shell mounts `ChartThemeProvider` from
`@mixto/widgets-kit/chart-tokens`, which still imports no value from `@mixto/core`. See [ADR
0194](0194-charts-inside-a-widget.md).
