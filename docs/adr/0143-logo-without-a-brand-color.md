# 0143. The logo goes in black or white according to the background, without a brand color

Phase and task: Fix

Date: 2026-11-25. Status: in main, not reviewed. Fix, N2. It does not touch sensitive paths. It changes
two points of [ADR 0126](0126-the-app-logo.md): the color of the logo and where the icons come from.

## Decision

The team's decision (25-Nov-2026): the logo has no brand color; black on light backgrounds, white on
dark. The indigo `#3d32e0`, which was a proposal, is discarded.

- **In the app**, `Logo` itself applies the theme's main text color (`text-foreground`). It does not
  inherit it: sidebar and top bar use another token for text. Screens pass only size and placement. That
  this text is legible on `background` and `surface` is already required by
  `packages/core/src/theme.test.ts`.
- **Two rules look after it.** `ui-rules.test.ts` allows one way of importing and calling `Logo`
  (`variant` and `className` as literals) and a list of size and placement classes; everything else goes
  red. `components/logo.test.tsx` checks the classes and attributes the component renders.
  `e2e/logo.spec.ts` compares the painted color with the theme's, light and dark, desktop and phone:
  that also covers style from an outer element.
- **Tab**: `app/icon.svg`, the symbol with its own stylesheet painting it `#111214`, or white under
  `prefers-color-scheme: dark`. Fallback: 16, 32 and 48 PNGs with the black symbol on transparent.
- **Home screen** (a proposal: the issue asks for the black square; the shape is ours): a `#111214`
  square without rounded corners (the phone trims them), white symbol. From the new SVG
  `mixto-icon-square-black.svg`, the previous square with a black background.
- **`docs/brand/logo/`**: indigo SVGs and PNGs are removed (still in git history).
  `node scripts/generate-brand.mjs` generates the other PNGs from the SVGs with the repo Playwright's
  Chromium and copies the app's to `apps/web/src/app/`. App icon, profile, link preview and both
  overviews move to black and white. Profile and preview carry the white symbol or logo on `#111214` (a
  proposal).
- **Live variants** (orchestrator's interpretation, 25-Nov-2026): the 3D block used exactly the brand
  indigo, written as `rgb(61,50,224)` built from sums, so it moves to grays, background included, and
  its PNG is regenerated. Particles, holographic and glass use their effects' colors, not the brand's,
  and stay.
- **The brand test**, `scripts/brand.test.mjs`, runs with `node --test` because turbo does not watch
  `docs/` and would treat an old run as passing. It forbids `#3d32e0` anywhere in `docs/brand/logo/`:
  hex, `rgb()` (including the sum-built form) and pixels within 8 levels. Outside `variantes/`, and in
  the app icons, it allows no color. SVGs use only `#111214` and white. It compares the app PNGs byte
  for byte with `docs/brand`'s, which ADR 0126 left unchecked. Another file type, an unreadable PNG or a
  new app icon goes red.

## What is assumed and what happens if it fails

- It assumes the browser applies the SVG's stylesheet when drawing it as an image, even though the
  response carries the app's content policy, which forbids inline styles. Chromium does:
  `e2e/logo.spec.ts` checks by drawing it with the real headers. Opened as a page (`/icon.svg` in the
  address bar) the stylesheet is blocked. The policy is unchanged.
- Not tested in Firefox or Safari. If Firefox blocked the stylesheet, the icon would stay black in dark
  too. A browser not using SVG icons takes a black PNG. Either way the icon is barely visible on a dark
  bar; nothing is lost.
- Which icon each browser picks is not tested: the walkthroughs' `headless_shell` does not request the
  tab icon. Checked by hand once (25-Nov-2026) with Playwright's full Chromium 153
  (`chromium.launch({ channel: "chromium" })`), serving on a free port the five `<link>` the app emits
  with a no-inline-styles policy: in light and dark it requested only `/icon.svg`. If a future version
  preferred a PNG, the tab would stay black in dark too.
- A theme whose text is illegible on `surface` leaves the logo barely visible, like the text.
- The call rule reads code as text. An unrecognized way of using `Logo` goes red, not green.

Each rule was deliberately broken and its test went red: a call with `text-primary`
(`ui-rules.test.ts`); `Logo` with `text-primary` or without a color class (`logo.test.tsx`); an indigo
PNG in the app, an indigo PNG and SVG in `docs/brand/logo/`, the previous 3D block (HTML and PNG) and
the tab SVG without dark mode (`scripts/brand.test.mjs`). With a build carrying `Logo` in the primary
color, an indigo PNG and the SVG without dark mode, `e2e/logo.spec.ts`'s cases failed
(`~/.mixto/e2e-con-turno.sh e2e/logo.spec.ts`).

## For the tasks that follow

- A new screen writes `<Logo />` with size and placement classes. A placement class missing from the
  list is added to `CLASE_DE_TAMANO_O_LUGAR`, never a color one.
- Brand PNGs are not hand-edited: change the SVG or generator and rerun.
- Possible improvement: a fallback PNG with a black square and white symbol (`mixto-icon-black.svg`)
  would be visible on light and dark bars. The issue asked for a black PNG.
- The internal log's "Marca" note still names indigo: the orchestrator will fix it.
