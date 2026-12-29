# 0166. The page viewer: widgets from the installation, states, isolation and data in parts

Date: 2026-11-26. Status: accepted, reviewed. F2 task 9 (N3). It touches sensitive paths
(`packages/widgets/src/`, `.pnpmfile.cjs`, `scripts/connectors-installed.cjs`,
`scripts/generate-connectors.mjs`): it has its own review before entering main.

## What was missing

The page document (0151), the widget contract (0157) and the saved pages (0159) had nobody to draw them.
`getPageDeps` built an empty registry, so no page with widgets could be published.

## Decision

### 1. The widget registry comes from the installation (the pattern of 0081)

- **A widget is `packages/widget-<tipo>`**, with the name `@mixto/widget-<tipo>`, which exports the
  definition in `.` (`export const widget`) and its loader in `./client` (`export const load`), the same
  function the definition uses. The rule is in `scripts/connectors-installed.cjs` (`findWidgets`), next to
  the one for connectors. `.pnpmfile.cjs` adds them to the app, `check-deps` applies to them the `src/`
  rule of 0094 and that they do not depend on another widget or on a connector, and
  `scripts/generate-connectors.mjs` writes two files that are not committed:
  `apps/web/src/widgets-generated/server.ts` and `client.ts`. They go in a folder of their own because the
  test of the atomic replacement of 0081 requires that nothing else be left next to the connector
  registry. No `turbo.json` changes: the app's `conectores` task already runs the generator and its inputs
  already include the rule, the generator and the code of the packages.
- **The type and the origin come from the folder.** The definition has to declare the type of its folder,
  and `widget-x-…` is from outside; the others, from the catalog. The package cannot say it in another
  field. A package that does not fit (without `widget`, another type, another loader) stops the registry,
  naming each package (`apps/web/src/server/widgets.ts`).
- **What is assumed:** that everything in `packages/` is code the repo reviews. The folder does not stop
  someone with access to the repo from calling a package of theirs `widget-medidor`. The day there are
  third-party widgets that can be installed (F6), whoever installs them has to give the origin, not the
  package.
- **The done condition** ("adding one only changes its folder and the lockfile") is tested by
  `scripts/create-widget.test.mjs` in a disposable copy: it adds a widget, compares the content of all the
  files before and after, and requires that outside its folder only `pnpm-lock.yaml` change, that the app
  compile and that its registry list it.

### 2. Test widgets only get into a test build, and only exist with `ENABLE_TEST_WIDGETS=1`

The walks and `verify-mixto` need a widget that fails on drawing and another that draws rows, in the
built app. `packages/widget-x-mixto-prueba-rota` and `-valor` carry `mixto.testOnly: true` (only allowed
in `widget-x-…`; a value that is not a boolean stops the registry). There are two keys, and both are
needed:

- **At build time, `MIXTO_BUILD_TEST_WIDGETS=1`.** Without it, the generator
  (`scripts/generate-connectors.mjs`, `widgetsForBuild`) does not write them into the server registry or
  into the browser's loader map, and `apps/web/next.config.ts` does not pass them to `transpilePackages`
  (`testWidgetsLeftOut`), so not even their name is left in the configuration the build keeps. Their code
  does not get in. Any value other than `1`, `0` or empty stops the build. The rule lives in
  `scripts/connectors-installed.cjs`, next to the one for what a widget is. It is declared in turbo's
  `env` (`apps/web/turbo.json`) in the tasks that run the generator. Only the builds of the walks set it:
  the CI `flows` job and the build step of the local control. The image (`deploy/server/Dockerfile`)
  builds with it at `0`, and a serverless deployment builds without it.
- **At run time, `ENABLE_TEST_WIDGETS=1`.** The server only registers the ones the build brings with this
  variable (documented in `docs/installation.md`, "Test widgets"). Without it, publishing one answers
  `unknown_widget_type`, the viewer does not draw it and the data door asks nothing of it.

With the build one off, the run-time one makes nothing appear: there is nothing to register.

**It is tested by:**

- `scripts/widgets-installed.test.mjs`: what gets in according to the build variable.
- `scripts/test-widgets-in-build.mjs`: it checks a build (chunks, loader map, `.nft.json` traces,
  packages) and fails on any trace of them. The CI `build` job runs it on `apps/web/.next`, and the
  `Dockerfile` before going on building the image.
- The image test: it starts the app with `ENABLE_TEST_WIDGETS=1`, checks that a test widget cannot be
  published and checks the whole folder of the image.

The walks run on a build with the test widgets, and the image is built separately, with its own
`pnpm --filter @mixto/web build`. There was never a single build. The difference between the two builds is
what the generator sets: the two test packages, their lines in the registry and their chunks. Their
component goes in a separate chunk that is only downloaded if a page draws it.

### 3. What the component receives (`packages/widgets/src/view.ts`)

`WidgetViewProps`: `id`, `type`, `options` (resolved, with their default values), `data` (`main` and
`extra`, or `null`), `locale` (the screen's language), `format` and `areas` (what goes in each area of a
container, already drawn). It does not change the widget contract of 0157: it left this for this task.
The result is `ShapedResult` of the shape engine; an assignment in `lib/viewer/pieces.test.ts` stops
compiling if it changes. The period comparison (task 7, still outside main) is not in `WidgetData`:
whoever draws it first adds it (tasks 8 and 12), with the shape of task 7.

**The format (ADR 0164).** The values arrive as they travel and are written with the single function,
never with one of their own. The viewer hands over **only data**, in `format`:

- `environment`: language, time zone, currency and week start **of the workspace**. The server screen
  reads them (`p/[page]/page.tsx`) and they come down as plain data. The function does not use the week
  start today (it writes no weeks): it goes for the widget that groups by or draws one.
- `reasonText`: the text of a value that cannot be written, with the keys `format.reasons` in the screen's
  language. A widget package does not have the app's catalog.

The function **travels with the code of each type**: the component imports `@mixto/core/format` and
builds its formatter with `tolerantFormatter(format.environment)`. Faced with a zone the browser does not
know, it goes on without a zone instead of throwing (0164, point 3; if it threw, the error boundary would
report as broken all the widgets with data). It prepares one function per column, not per cell. The form
of each column comes from `resolveFormat` with its `type` and with `format` and `decimals`, which
`WidgetColumn` adds as **optional**: they are the column settings of the dataset (0038). `ShapedColumn` of
the shape engine does not bring them today, so as long as task 8 does not send them, the type rules.

For that, `packages/core/src/format.ts` is a **leaf**: it imports nothing at run time and is published on
its own as `@mixto/core/format`. `DATASET_COLUMN_MAX_DECIMALS` moved from `datasets.ts` to it
(`@mixto/core` still exports it) and `tolerantFormatter` moved from the app's `lib/format.ts`, which a
package cannot import. `format-leaf.test.ts` goes red if the leaf imports anything at run time.

`preparePageWidgets` is `validatePageWidgets` widget by widget: publishing requires the whole page,
drawing it does not. A widget whose type is not there, whose options do not pass, whose conversion fails
or whose check throws comes out `unavailable`, and the others come out ready. This decides what 0157 left
to the viewer ("it shows it as an error or isolates it"): it is isolated and recorded on the server.

### 4. The page and the grid

- `/w/[slug]/p/[dirección]` draws the published version. `server/page-viewer.ts` looks up the short
  address in the workspace (without going through the list of 500) and uses `getPage`, which decides who
  sees it: whoever does not edit cannot tell an unpublished page from one that does not exist; whoever
  edits sees that it is missing publication.
  What is not seen is answered with the "not found" screen and **status 200**, not 404: the response is
  already being streamed under `w/[slug]/loading.tsx` when the page finds out. The reader's walk checks
  what matters: an unpublished one and one that does not exist give the same status, the same title and
  the same text, and neither the title nor the name of the page travels in the response.
- A model without ids of datasets, parameters or filters goes to the browser.
- **`visibleWhen`** is resolved on the server: what is not seen neither travels nor asks for data. A group
  is never met (there are no groups yet, F3). A variable is checked against its default value until task
  10.
- The grid is 12 columns. The positions per breakpoint go in a `<style>` with a nonce (the `style`
  attribute is blocked, 0058); tablet from `breakpointScale.md` and desktop from `lg`, the only list. The
  height of each row is set by the cell (`min-height` in steps of the spacing scale), so the loading
  silhouette already has the final size and an empty row closes.
- Containers draw their children by area (up to 10 levels). If the container cannot be drawn, its
  children are shown all the same below its error.
- A widget off screen does not load its code until it comes near (`IntersectionObserver`, with a margin of
  half a screen). On printing, all are drawn.

### 5. States and isolation

Every state comes out of `AppDataState` (D5): loading, no data (the main shape without rows), error (with
the action according to the F1 class), no permission, incomplete (some shape cut) and stale (a part with
`stale`). A widget that asks for no data does not go through the data states; while its code downloads it
does show the loading silhouette. Each component has its own error boundary; what it throws stays in its
cell, with «Intentar de nuevo», and it is tried again if new data arrives. What fails in the widget itself
(it crashes on drawing, its type is not there or its code does not arrive) uses the catalog's error state
with its own title, «No se pudo mostrar este widget»: the common title speaks of data that could not be
loaded, and that did not happen (seen while using the app).

### 6. How it asks for and receives the data (what task 8 fulfills)

Types and reading in `lib/viewer/protocol.ts`.

- **One request** per open page: `POST /api/w/[slug]/pages/[pageId]/data` with
  `{ protocol: 1, versionId, variables, widgets }`. `widgets` are all the visible ones that ask for data,
  without repeats. Never links or filters. `variables` is `{}` today (task 10). A widget's «Intentar de
  nuevo» asks only for that one.
- **Response:** `200` `application/x-ndjson`, one part per line, in any order and each one as soon as it
  is ready. Empty lines: they are ignored and keep the response alive.
  - `{ widget, status: "ok", data: { main, extra }, stale? }`. Each shape is a `WidgetResult`.
  - `{ widget, status: "error", code, sourceClass? }`: `code` of `AppError`; `sourceClass`, the F1 class,
    from which the text with the suggested action comes. **The error is per widget:** a dataset that
    fails does not cut the response.
  - `{ widget, status: "forbidden" }`.
  - **Cut result:** `truncated: true` in the shape; the viewer says so next to the data.
  - **Previous one while the new one arrives:** `stale: true`, and then another part of the same widget.
    The last one rules.
- **What does not arrive:** if the response closes without a widget's part, the widget stays in error
  (`missing`); if only the previous one arrived, it keeps showing it as stale. Parts of widgets not asked
  for are ignored. A malformed line, or one of more than 16 MiB, cuts the reading. `401`/`403`: no
  permission; `409`: "the page changed", with reload; any other status: error.
- **Who cuts and after how long:** the viewer aborts after **120 s without any byte** or **600 s in
  total** (`data-source.ts`). A query may wait for its turn longer than 120 s: the route has to send empty
  lines while it works (for example every 15 s). A cut response loses nothing: the widget offers to try
  again. On finishing by any path the viewer aborts the request: in a response that is not 200, the unread
  body left it open (seen while using the app).
- **Two responses at once** (a retry while the first is still open): each widget only accepts parts of the
  last request that asked for it (`data-controller.ts`).
- **The server's door, already written:** `openPageData` and `servePageData` (`server/page-viewer.ts`).
  The route of task 8 goes through there. Before reading a piece of data it requires that whoever asks see
  the page and that it be published (`not_found`, also for whoever edits a draft), that `versionId` be the
  published one (`conflict`, `stale_page_version`) and that each widget asked for belong to that version,
  have data and be visible to the person (`validation_failed`, `unknown_widget`). `servePageData` also
  lets out only the parts of the widgets asked for. Task 8 writes the provider (`PageDataProvider`), the
  route, `encodePart` and the empty lines.

### 7. The code of each type and the weight

The component is asked for with the contract's `load`, only when a page draws it
(`lib/component-loader.ts`): one shared load per type, cut at **20 s**, and a failed one is not
remembered. Memory holds at most one entry per installed type.

**Weight.** "Initial load" is all the scripts the browser downloads until the page is drawn, without the
widgets' chunks, compressed with gzip (without the chart libraries, which no widget uses yet). It is
repeated from the root with:

```sh
pnpm build && ~/.mixto/e2e-con-turno.sh visor.spec.ts -g "carga inicial"
```

(off this machine, `pnpm --filter @mixto/web test:e2e visor.spec.ts -g "carga inicial"`). The walk uses
the already built app: without the `pnpm build` it measures the previous one. It prints the figure and
fails from 200,000 bytes. With this change, with task 11 already merged, it printed **169.3 kB** (13
scripts; 165.4 kB the 11 the HTML asks for). What had to be taken out of the shell to get within the
budget:

- `browser-setup.tsx` (root layout) imported Zod only to set it to `jitless`: every screen downloaded it.
  Now it writes it into `globalThis.__zod_globalConfig` (`lib/zod-jitless.ts`), which is what Zod reads;
  `zod-jitless.test.ts` checks it against the installed Zod.
- `user-menu.tsx` imported the modes from `lib/theme-css.ts`, which drags in `@mixto/core`: they go in
  `lib/mode.ts`.
- With task 11, the shell mounts `ChartFormatProvider`, and through its file came down the `@mixto/core`
  barrel and Zod: just by merging it, the same walk printed **216.9 kB** and went red. The provider goes
  on its own in `chart-format-provider.tsx`, which imports nothing but types from the leaf;
  `useChartValues` stays in `chart-format.tsx`, which comes down with the charts.
- The providers of the chart theme and of the row height imported values from `core`: they were split into
  `chart-theme-provider.tsx` and `table-row-height-provider.tsx`.
- `@mixto/ui` declares `sideEffects: false`, and the dialog and the tooltip, which the viewer does not
  use, no longer travel.
- **The shell's menus (account and workspace) are loaded on use.** Everything that uses Radix's menu lives
  in `components/shell/shell-menus.tsx`, which only `lazy-menu.tsx` asks for: when the pointer or the
  focus comes near, and on activating it. Until then there is a button of its own with the same name and
  `aria-haspopup`; when the code arrives it is swapped for the Radix menu already open, which on closing
  returns the focus to the button. If the person moves away with the keyboard before it arrives, it does
  not open on top of them. `createComponentLoader` cuts the load at 20 s. If it does not arrive (the real
  case: a tab opened before a deployment), this is said and **reloading** is offered, because «Salir» and
  «Cuenta» only exist in that menu. The layout passes data to the shell (`accountHref`), not elements:
  `AccountItem` and `SignOutItem` as server elements took Radix into the initial load. The weight walk
  fails if any script of the viewer brings `data-radix-menu-content`, and another one walks the keyboard
  and the failure with reload.
- On opening it with the keyboard the first time, the focus stays on the menu and the first down arrow
  goes to the first option (Radix did not see the key that opened it).

## What is assumed, and what happens if it fails

- **That each round of conversions takes out at least one.** `preparePageWidgets` repeats until the
  converted page passes. Each round that does not close has at least one problem, and `culprits` gives
  each problem at least one converted widget: that one stops being converted, so with N widgets N rounds
  and one more are enough. With data the cap is not exhausted. The guard that remains afterward (what was
  not converted is not drawn) covers `culprits` ceasing to fulfill it; `view-round-limit.test.ts` builds
  that case by hand by replacing it.

- **That a component does not get stuck in an endless loop.** The browser uses a single thread: that
  freezes the tab and no error boundary isolates it. The review of each widget guards it. No data is lost
  or corrupted.
- **That Zod keeps reading `__zod_globalConfig`** (4.6.7, fixed version). If a new version changes it,
  `zod-jitless.test.ts` goes red; if it happened anyway, the content policy would block the attempt and
  the walks' watcher would see it. It touches no data.
- **That `IntersectionObserver` exists**; without it, everything is drawn at once.

## Proposals: what the plan did not ask for

`ENABLE_TEST_WIDGETS`; the `openPageData`/`servePageData` door; that the children of a broken container
stay visible; the deadlines of 20, 120 and 600 s.
Also the widget error's own title: `AppDataState` accepts `title`, as it already accepted `body`; the
state and its drawing are still the catalog's (D5).

## For the tasks that follow

- **Task 8:** see point 6. `DATA_SOURCE_CLASSES` repeats `SOURCE_ERROR_CLASSES`; a test compares them. The
  route has to be added to the permission recipes of the routes.
- **Task 10:** `PageViewer` passes `variables: {}`; `visibleWhen` uses the default values on the server
  (`lib/viewer/visibility.ts`). **The weight:** the «carga inicial» walk fails if the viewer reaches
  200 kB; whatever adds code to the browser looks at that figure, and what is not needed for drawing is
  loaded on use (like the shell's menus).
- **Format (task 8):** send in each `WidgetColumn` the `format` and the `decimals` of the dataset column
  when the result column keeps its meaning (a grouping or a sum of an amount is still an amount; a count
  is not). Without them an amount comes out as a number.
- **Format (widgets):** import from `@mixto/core/format`, never the `@mixto/core` barrel in what runs in
  the browser (it brings Zod); `tolerantFormatter(format.environment)`, `resolveFormat` per column and
  `format.reasonText`. The `component.test.ts` of the value test widget is the example of the test. The
  viewer formats nothing.
- **Widgets (12 to 18):** a `widget-<tipo>` package with `zod`, `./client` (which starts with
  `"use client"`; see "Changes from the review") and its test with `checkWidgetContract`. The states are
  not drawn in the component. `globals.css` picks up the Tailwind classes with
  `packages/widget-*/src/**/*`. A pattern that ends in the folder picks up nothing
  (`lib/viewer/widget-styles.test.ts`, which compiles that line, checks it).
- **Sensitive paths (proposal for whoever looks after `docs/templates`):** `packages/widget-*/src/` runs
  in the browser and on the server and is not in the list.
- **Missing from the rationale and not asked for by any other change:** automatic refresh, a print view
  (today all are only drawn on printing), a menu per widget and an age notice, a preview of the draft
  (task 21), a list of pages and its link in the navigation.

## Changes from the review

Reviewed by: Opus 5.5, high (26-Nov-2026). Two failures, both seen with a walk in red before the fix.

- **A widget that suspended took the page with it.** The component did not have a `Suspense` boundary of
  its own: if it suspended (a promise that is never fulfilled, a `lazy` of its own, a `use` of a piece of
  data), React looked for the route's (`w/[slug]/loading.tsx`) and the whole page went back to the loading
  silhouette, the title and the healthy widgets included; with a promise that is never fulfilled, forever.
  Now each cell wraps its component in `Suspense`, inside its error boundary: the one that suspends stays
  "loading" in its cell and the others go on. A suspended container has its children in its areas, so they
  wait with it, as while its code downloads.
- **A widget with state or effects did not build, or got into the initial load.** The definition carries
  `load` (0157), so the server reaches `./client` and, through its `import()`, also compiled the component.
  One that uses `useState` or `useEffect` breaks the build ("importing a module that depends on
  `useEffect` into a React Server Component module"); marked `"use client"`, the component becomes a
  client reference of the route and its chunk travels in the scripts of the viewer's HTML, before the cell
  comes near (measured on a page that uses that type). The two test widgets did not see it because they
  had no state. The client boundary goes in `./client`: `findWidgets` requires it to start with
  `"use client"` (`scripts/widgets-installed.test.mjs`), so the server stops there and the component comes
  down only to the browser and only when a page draws it.
- **The broken test widget** adds `modo` (`dibujo`, the factory value; `espera`, `efecto` and `bucle`).
  The walk «un widget que se suspende para siempre, lanza en un efecto o dibuja sin fin no se lleva la
  página» uses them, and since `efecto` and `bucle` have state, the weight walk now covers a widget with
  state.
- **The code of the test widgets traveled in the image.** Point 2 justified it with "a single build", but
  the image is built with its own `pnpm --filter @mixto/web build` and in serverless whoever deploys
  builds. The generator leaves them out unless `MIXTO_BUILD_TEST_WIDGETS=1`, and point 2 already says how.
  With the earlier code, the build checker and the image test went red.
- **A `mixto.testOnly` that was not a boolean was read as "no".** With `"true"` written as text, the test
  widget stayed registered as a normal one, without `ENABLE_TEST_WIDGETS`. Now it stops the registry
  (`scripts/widgets-installed.test.mjs`).

> **Note (2026-11-27, ADR 0182):** point 4 said that with the cell's `min-height` "the loading silhouette
> already has the final size". It was not true: the state panel asked for its own height and the cell grew
> up to it. Since ADR 0182 the panel takes up the cell, and the cell measures the same loading, without
> data, with an error and with data.

## Note of 2026-11-26: what task 10 changed (ADR 0178)

- The viewer no longer asks with `variables: {}`: it sends the value of each variable, and `openPageData`
  checks it again against the published version.
- `visibleWhen` is checked against the value with which the page is being viewed, not against the default
  one.
- On changing a variable, not everything is asked for again: only the widgets whose data use it.

## Note of 27-Nov-2026 (ADR 0183)

The batch data route is in place (task 8): the provider is `server/page-data.ts` and the route,
`app/api/w/[slug]/pages/[pageId]/data/route.ts`, with an empty line every 15 s. Each `WidgetColumn`
carries the `format` and the `decimals` of the dataset column when the column keeps its meaning (ADR 0183,
point 7). `visor.spec.ts` goes on with the test source in the browser; `visor-por-partes.spec.ts` and
`visor-por-partes-telefono.spec.ts` walk the real route.

## Note of 27-Nov-2026 (ADR 0194)

`chart-theme-provider.tsx` is no longer in the app: the shell mounts `ChartThemeProvider` from
`@mixto/widgets-kit/chart-tokens`, which still imports no value from `@mixto/core`. See
[ADR 0194](0194-charts-inside-a-widget.md).
