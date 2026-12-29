# 0008. Languages, theme from the database and a frame that adapts

Date: 2026-11-17. Status: accepted. Tasks 8 and D3 of F0.

## Decision

- **Languages with next-intl, without the language in the route.** The addresses are those of the plan
  (`/w/[slug]`, `/setup`, ...). The language is chosen on each request with `pickLocale`
  (`apps/web/src/i18n/locales.ts`), in this order: the language saved in the account, this browser's
  `mixto-locale` cookie, the space's language, the `Accept-Language` header and, at the
  end, the first of `LOCALES` (`es`, `en`). The texts live in `apps/web/messages/es.json`
  and `en.json`; Spanish is the reference for keys and next-intl's types check each
  key at compile time. The space's language counts only inside its screens and only for whoever
  is a member: the step before each route (`proxy.ts`) notes the requested route and the choice of
  language reads the space from there. To whoever is not a member the language does not say whether the space exists.
- **The saved theme is written as CSS variables on each request.** The server reads the space's default
  theme (without cache) and emits it in a `<style>` tag as `--mx-*`
  (`apps/web/src/lib/theme-css.ts`). Tailwind 4 maps its color classes to those variables and its
  own palette is erased (`--color-*: initial`), so a component has no way of using
  a color that does not come from the theme. Changing a color in the database is seen on the next request,
  without recompiling.
- **Light, dark or according to the system.** The `mixto-mode` cookie saves the choice; the server
  puts `data-mode` on `<html>` so that the first paint already comes out right. With `system`, a
  `prefers-color-scheme` rule chooses the variant.
- **Frame in three sizes (D3).** Desktop (1024 px or more): a sidebar with text that
  can be folded to icons (`mixto-sidebar` cookie). Tablet (768 to 1023 px): a rail of icons.
  Phone: a top bar with the space and the account, and a bottom bar with the sections. The
  sections are a list of data (`apps/web/src/lib/nav.ts`) with the permission each one asks for;
  the server sends the frame only those the role allows.
- **Pieces of our own on Radix.** Menus use Radix primitives directly, with
  classes that come from the theme. A component generator is not used: the base pieces arrive with
  D1 and are changed here without touching the screens.
- **Rules checked by tests** (`apps/web/src/ui-rules.test.ts`): both languages have
  the same keys and none empty; no file of the app writes a color (hexadecimal,
  `rgb()`, `oklch()` or another function, or classes of Tailwind's palette); no component
  writes visible text outside the language keys.

## Proposals (not asked for in the plan)

- The screens that are outside a space (first startup, sign-in, accepting an invitation)
  use the theme of the installation's first space; if there is none, the factory one.
- If the saved theme cannot be opened (damaged or of an unknown version), the screen uses
  the factory one and the log notes `theme.unreadable`. That way a broken theme does not leave the app without
  colors.
- A color's value is checked again before writing it in the sheet, although the schema already
  validated it, and a typeface with symbols that could close the tag is replaced with the factory
  one.
- On tablet the sidebar always stays as a rail of icons, to give the width to the content.

## Adjustment in `@mixto/db`

- `MIGRATIONS_DIR` is built with `join(dirname(fileURLToPath(import.meta.url)), "..", "drizzle")`.
  The previous form, `new URL("../drizzle", import.meta.url)`, makes the app's bundler
  try to include the folder as a file and the build fails as soon as the app imports
  `@mixto/db`.
- `@mixto/db/testing` exposes `createTestDatabase` for the app's tests.

## Note of 25-Nov-2026

The theme is still read on each request, but compiling it now has a cache by version, and the
sizes, weights, radii and motion also come from the theme: ADR 0141.
