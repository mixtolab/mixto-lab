# 0126. The app logo: a single component and the tab icons

Date: 2026-11-23. Status: in main, not reviewed. Fix, N2, outside the F1 plan
by decision of the team (23-Nov-2026). It touches no sensitive paths.

> **Note (2026-11-25, [ADR 0143](0143-logo-without-a-brand-color.md)):** it no longer holds that whoever
> uses the logo gives it its color (`text-primary`): `Logo` sets the theme's text color. The
> icons are no longer indigo, `app/icon.svg` is added, and `scripts/brand.test.mjs` compares the copied PNGs
> with those in `docs/brand/logo/png/`.

> **Note (2026-12-26, [ADR 0230](0230-the-product-is-called-mixto-lab.md)):** the full logo moves to the
> `mixtolab-logo-*` variant, on an 821 × 160 canvas.

## Decision

- **A single component draws the logo**: `apps/web/src/components/logo.tsx`. The screens ask for
  `<Logo />` (name and symbol) or `<Logo variant="symbol" />` and do not know what it is like. The paths
  live in `logo-paths.ts`, taken from `docs/brand/logo/svg/mixto-logo-negro.svg` (the solid logo,
  the everyday one) with decimals to three digits.
- **No color of its own**: the SVG is painted with `currentColor`. Whoever uses it gives it a theme class
  (`text-primary`), so in light and in dark it follows the saved theme and no component
  writes a color. The theme's contrast test already requires `primary` to be readable on `surface` and
  `background`.
- **The alternative text** comes from the key `app.name` (`role="img"` and `aria-label`). No
  keys were added.
- **Where it goes**: the common `layout` of the public screens (sign in, first startup, invitation,
  recover the password), the sidebar of the shell (symbol on tablet and collapsed, full
  logo on desktop when expanded) and the phone's top bar (symbol).
- **The icons** are files of the `app/` directory, as Next expects them: `icon1.png`,
  `icon2.png`, `icon3.png` (16, 32 and 48) and `apple-icon.png` (180), copied from
  `docs/brand/logo/png/`. Next declares each one in the page with its `sizes`. They are copied because
  `docs/brand` is not part of the app's build.
- **Proposal (not asked for)**: in the phone's top bar goes the symbol alone, and the full
  logo stays for the sidebar and the public screens.

## What is assumed and what happens if it fails

- It is assumed that the theme's `primary` gives enough contrast on `surface` (the theme's test
  requires it). If an installation sets a theme that does not, the logo looks bad, but the name is still
  accessible and nothing is lost.
- The copied PNGs can end up different from those in `docs/brand/logo/png/` if someone changes one
  and not the other. The walk `logo.spec.ts` checks that the page declares them and serves them, not that
  they are identical.

## For the tasks that follow

- When the theme editor (M8, the internal log) lets the installation's logo be
  set, the change is only inside `Logo`: read the saved logo and draw it; the screens
  are not touched. A custom logo will bring its own alternative text.
- Every new logo on a screen goes with `<Logo />`, never with a separate `<svg>` or `<img>`.
- The tab icon of an installation with its own logo (today fixed, Mixto Lab's) is left for that same task.
