# 0143. The logo goes in black or white according to the background, without a brand color

Date: 2026-11-25. Status: in main, not reviewed. Fix, N2. It does not touch sensitive paths. It changes two
points of [ADR 0126](0126-the-app-logo.md): the color of the logo and where the icons come from.

## Decision

The team's decision (25-Nov-2026): the logo has no brand color; it goes in black on a light background and in
white on a dark background. The indigo `#3d32e0`, which was a proposal, is discarded.

- **In the app**, `Logo` itself sets the theme's main text color (`text-foreground`). It does not inherit it:
  the sidebar and the top bar paint their text with another token. The screens pass it only size and place.
  That text reads over `background` and over `surface` is already demanded by
  `packages/core/src/theme.test.ts`.
- **Two rules look after it.** `ui-rules.test.ts` admits a single way of importing `Logo` and of calling it
  (`variant` and `className` written as text) and a list of size and place classes; everything else goes red.
  `components/logo.test.tsx` looks at which classes and attributes the component draws. `e2e/logo.spec.ts`
  compares the painted color with that of the theme, in light and dark, on desktop and phone: that also covers
  a style arriving from an outside element.
- **Tab**: `app/icon.svg`, the symbol with a sheet of its own that paints it `#111214` and, with
  `prefers-color-scheme: dark`, white. As a fallback, the 16, 32 and 48 PNGs with the black symbol over
  transparent.
- **Home screen** (a proposal: the issue asks for the black square; the shape is from here): a `#111214` square
  without rounded corners, which the phone trims, with the symbol in white. It comes out of the new SVG
  `mixto-icon-square-black.svg`, which is the square from before with a black background.
- **`docs/brand/logo/`**: the indigo SVGs and PNGs are removed (they stay in the git history).
  `node scripts/generate-brand.mjs` generates from the SVGs the rest of the PNGs with the Chromium of the
  repo's Playwright and copies to `apps/web/src/app/` those of the app. The app icon, the profile, the link
  preview and the two overviews move to black and white. The profile and the preview carry the symbol or the
  logo in white over `#111214` (a proposal).
- **Live variants** (interpretation of the orchestrator, 25-Nov-2026): the 3D block used exactly the brand
  indigo, written as `rgb(61,50,224)` built with sums, so it moves to grays, with its background, and its PNG
  is regenerated. Particles, holographic and glass use colors of their effect, not the brand one, and stay as
  they were.
- **The brand test**, `scripts/brand.test.mjs`, runs with `node --test` because turbo does not look at `docs/`
  and would take an old run as passed. It forbids `#3d32e0` in all of `docs/brand/logo/`: in hexadecimal, in
  `rgb()` (also the one built with sums) and in pixels within 8 levels or less. Outside `variantes/`, and in
  the app's icons, it admits no color. The SVGs only use `#111214` and white. It compares byte by byte the
  app's PNGs with those of `docs/brand`, which ADR 0126 left unchecked. A file of another kind, a PNG it cannot
  read or a new icon in the app go red.

## What is assumed and what happens if it fails

- It is assumed that the browser applies the SVG's sheet when it draws it as an image, even if the response
  brings the app's content policy, which does not admit inline styles. In Chromium it is so: `e2e/logo.spec.ts`
  checks it by drawing it with the real headers. Opened as a page (`/icon.svg` in the bar) the sheet is
  blocked. The policy was not touched.
- It was not tested in Firefox and Safari. If Firefox blocked the sheet, the icon would stay black also in
  dark. A browser that does not use SVG icons takes a black PNG. In both cases, on a dark bar the icon is
  hardly seen; nothing is lost.
- Which icon each browser chooses does not stay in a test: the `headless_shell` of the walks does not ask for
  the tab icon. It was checked by hand once (25-Nov-2026) with Playwright's full Chromium 153
  (`chromium.launch({ channel: "chromium" })`), serving on a free port the five `<link>` the app emits with a
  policy without inline styles: in light and in dark it asked only for `/icon.svg`. If a future version
  preferred a PNG, the tab would stay black also in dark.
- A theme whose text does not read over `surface` leaves the logo hardly visible, like the text.
- The rule of the calls reads the code as text. A way of using `Logo` it does not recognize goes red, not
  green.

Each rule was broken on purpose and its test went red: a call with `text-primary` (`ui-rules.test.ts`); `Logo`
with `text-primary` or without a color class (`logo.test.tsx`); an indigo PNG in the app, an indigo PNG and SVG
in `docs/brand/logo/`, the 3D block from before (its HTML and its PNG) and the tab SVG without dark mode
(`scripts/brand.test.mjs`). With a build that carried `Logo` in the primary color, an indigo PNG and the SVG
without dark mode, the cases of `e2e/logo.spec.ts` failed (`~/.mixto/e2e-con-turno.sh e2e/logo.spec.ts`).

## For the tasks that follow

- A new screen writes `<Logo />` with size and place classes. If a place class the list does not have is
  needed, it is added to `CLASE_DE_TAMANO_O_LUGAR`, never a color one.
- The brand PNGs are not edited by hand: the SVG or the generator is changed and it is run again.
- Possible improvement: a fallback PNG with a black square and white symbol (`mixto-icon-black.svg`) would be
  seen on light and dark bars. The issue asked for a black PNG.
- The "Marca" note of the internal log still names the indigo: the orchestrator corrects it.
