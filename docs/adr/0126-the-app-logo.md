# 0126. The app logo: one component, and tab icons

Phase and task: F1

Date: 2026-11-23. Status: in main, not reviewed. Fix, N2, outside the F1 plan by team decision
(23-Nov-2026). It touches no sensitive paths.

> **Note (2026-11-25, [ADR 0143](0143-logo-without-a-brand-color.md)):** the logo's user no longer sets
> its color (`text-primary`): `Logo` applies the theme's text color. Icons are no longer indigo,
> `app/icon.svg` is added, and `scripts/brand.test.mjs` compares the copied PNGs against
> `docs/brand/logo/png/`.

> **Note (2026-12-26, [ADR 0230](0230-the-product-is-called-mixto-lab.md)):** the full logo moves to the
> `mixtolab-logo-*` variant, on an 821 × 160 canvas.

## Decision

- **One component draws the logo**: `apps/web/src/components/logo.tsx`. Screens ask for `<Logo />` (name
  and symbol) or `<Logo variant="symbol" />` without knowing what it looks like. The paths live in
  `logo-paths.ts`, taken from `docs/brand/logo/svg/mixto-logo-negro.svg` (the solid everyday logo) with
  three decimal places.
- **No color of its own**: the SVG paints with `currentColor`. The user gives it a theme class
  (`text-primary`), so light and dark follow the saved theme and no component hard-codes a color. The
  theme contrast test already requires `primary` to be legible on `surface` and `background`.
- **The alternative text** comes from `app.name` (`role="img"` and `aria-label`). No keys added.
- **Placement**: the public screens' shared `layout` (sign-in, first startup, invitation, password
  recovery), the shell sidebar (symbol on tablet and collapsed, full logo on expanded desktop) and the
  mobile top bar (symbol).
- **Icons** are files in `app/`, as Next expects: `icon1.png`, `icon2.png`, `icon3.png` (16, 32 and 48)
  and `apple-icon.png` (180), copied from `docs/brand/logo/png/`. Next declares each with its `sizes`.
  Copied because `docs/brand` is not part of the app build.
- **Proposal (not requested)**: the mobile top bar shows only the symbol; the full logo stays in the
  sidebar and public screens.

## What is assumed and what happens if it fails

- It assumes the theme's `primary` has enough contrast on `surface` (the theme test requires it). If an
  installation's theme does not, the logo looks bad, but the name remains accessible and nothing is
  lost.
- The copied PNGs can drift from `docs/brand/logo/png/` if one is changed and not the other. The
  `logo.spec.ts` walkthrough checks the page declares and serves them, not that they are identical.

## For the tasks that follow

- When the theme editor (M8, internal log) allows setting an installation logo, the change is inside
  `Logo` only: read the saved logo and draw it; screens untouched. A custom logo brings its own alt
  text.
- Every new on-screen logo uses `<Logo />`, never a separate `<svg>` or `<img>`.
- Tab icons for an installation with its own logo (today fixed to Mixto Lab's) are left for that task.
