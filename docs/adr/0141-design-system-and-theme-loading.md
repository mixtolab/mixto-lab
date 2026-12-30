# 0141. Design system: three levels of tokens, theme as differences and cached compilation

Phase and task: F2 · 24

Date: 2026-11-25. Status: accepted, reviewed (boundary F2-1). F2 task 24. It touches sensitive paths:
`packages/core/schemas/theme.v2.json` (saved document).

## What was decided

1. **Three levels, and only one is saved.** The primitives (raw colors, sizes and weights) and the
   scales and component measures live in the code (`packages/core/src/theme-scales.ts`). The saved theme
   has only the semantic things a workspace can change: light and dark colors (with the chart palettes,
   axes, grid, tooltip and shadow), base radius, spacing unit, density and typefaces. So a new component
   token needs no new document version.
2. **Theme version 2: only differences.** Everything is optional. `resolveTheme` combines it with the
   factory one. Axis, grid and tooltip colors, and title and chart typefaces, follow another token
   unless the theme changes them. A new workspace is seeded with no differences.
3. **Conversion 1 to 2.** Version 1 saved the whole theme. The conversion removes what equals the
   **fixed snapshot** of version 1's factory theme (`defaultThemeTokensV1`), keeping the rest as
   differences. Against the snapshot, not the current factory theme: a published conversion must always
   give the same result. A v1 theme looks as before. Assumed: a value equal to the then-factory one was
   not a choice; if it was, that color now follows the factory one and would differ only when the
   factory changes. Nothing saved is lost: the row is not rewritten on read. A token version 2 rejects
   is dropped with a warning (see "Changes from the review").
4. **An extra or invalid token is dropped, only that one.** The schema stays strict (the documents rule
   disallows objects that drop keys, and saving such a thing is rejected). On **display**,
   `readStoredTheme` keeps what it understands and logs what it does not. What is read this way is not
   saved back. A document of a newer version, without a version or not an object is not guessed: the
   factory theme is shown.
5. **Compilation cached by version.** `themeCss` builds the `--mx-*` variables. The row is read per
   request, and compilations are cached in-process, keyed by the SHA-256 of what is saved: a theme's
   version is its content. The `theme` table has no version column, and `updated_at` does not change on
   direct writes. Cap: 100 versions; beyond it, the least recently requested is evicted and recompiled
   later. The warning for a partially readable theme is logged once per compiled version, not per
   request.
6. **Loading.** The block is still a `<style>` with a nonce in the first response (ADR 0008 and 0058).
   Each color set also applies to `[data-mx-scope="light|dark"]`, used by the catalog to show both modes
   at once.
7. **Tailwind without scales of its own.** `globals.css` clears the color, text, weight, radius, shadow,
   easing and breakpoint scales, and declares the theme's by role (`text-body`, `font-strong`,
   `rounded-theme`, `h-control`, `layer-popover`). All spacing (`p-4`) is a multiple of the theme's
   unit. What Tailwind generates bypassing the theme (`z-10`, `rounded-full`, `duration-200`, or
   bracketed values for text, radius, shadow, weight, duration, easing or layer) is rejected by a test
   reading the code. Bracketed widths and layout columns (`grid-cols-[auto_1fr]`) are still allowed.
   Breakpoints cannot be variables: they are in the scale and repeated in `globals.css`, and a test
   compares them.
8. **Density and row height.** Density belongs to the theme and picks component measures. The results
   table renders only visible rows and needs a numeric height: the server provides it via context, with
   the theme.
9. **Catalog** at `/w/[slug]/settings/appearance/catalog`, with the `appearance.edit` permission. Built
   from the same lists as the stylesheet. Its test derives what must appear from the theme schema and
   `theme-scales.ts`'s exports, not from the lists the catalog iterates.
10. **Reduced motion:** with `prefers-reduced-motion: reduce` all durations are zero.

## The factory theme is a proposal

The assignment asked to start from the brand and the approved mockup. The repo has no approved mockup
(`docs/brand/` has logos, and the internal log says the visual level is not approved). On 25-Nov-2026
the orchestrator said to proceed this way while asking the team:

- app colors are kept (`primary` `#2563eb` and `#3b82f6`, ADR 0050), with the system typeface and radius
  8; no indigo or new typefaces;
- **all new tokens are proposals until the team approves the design:** sequential and diverging palettes
  (derived from today's blue, red and grays), chart colors, shadow, scales, component and density
  measures.

If the team brings a mockup, values change: factory theme, scales and, if a typeface is needed, its
file. Saved themes follow new values for what they did not override. The version 1 snapshot stays. If
the mockup needs a token absent from the schema (the customer's brand, say), that is version 3 with its
conversion.

## What is assumed, and what happens if it fails

- That nobody depends on a theme seeded earlier keeping the colors of that time. ADR 0050: there are no
  installations outside tests. One with the pre-0050 factory theme keeps those colors as differences
  (shown by `v2-default.json`). Nothing is lost.
- That different contents never share a SHA-256. If they did, a workspace would see another's colors; no
  data lost.
- That the browser uses 16 px per `rem` in the results table: if the user enlarges text, row height
  stays in pixels, as before this task.

## For the tasks that follow

- **Task 2 (chart layer):** `chartTheme(tokens, modo)` delivers palettes, axes, grid, tooltip and
  typeface resolved. A theme allows `oklch()`, and ECharts needs hexadecimal (ADR 0137).
- **Task 25 (components):** a new component's measures and colors go in `theme-scales.ts` and
  `globals.css`. No component uses `p-card` or `h-tab` yet.
- **Task 19:** the second factory theme and palette validation (contrast and color blindness). This task
  does not check series distinguishability.
- **F3 (editor):** save only differences; reject a theme failing the schema or contrast, naming token
  and reason; the brand (name, logo, icon) needs a new version. Per-user density, if done, comes via an
  attribute like the mode's.
- The contrast test measures the factory theme. Today a low-contrast theme can only be written directly
  in the database; F3's validation stops it.

## Changes from the review

Reviewed by Fable 5.2, high effort, on 25-Nov-2026.

- **Typefaces are parsed as a family list, not by counting quotes.** The stylesheet accepted a typeface
  with an even count of each quote type. With one type nested in the other (`fontMono` = `"'"'`, which
  the schema allowed), an open string swallowed the rest of the sheet: in the browser the page rendered
  without background or any color. Now a typeface is valid only as a comma-separated list of families,
  each wholly quoted with one quote type or written as bare words; otherwise the factory one replaces
  it, as before. The other quote type is not allowed inside quotes: a name like `"Letra d'Or"` falls
  back to factory.

Second round, before version 2 reaches main and freezes. Version 2's schema and frozen copy changed
(`packages/core/schemas/theme.v2.json`, not yet in main); version 1 and its copy did not.

- **One typeface rule, in the schema.** Version 2 accepted any 1 to 200 characters: a typeface the
  stylesheet discarded (`Source Sans 3, sans-serif`, with a bare word starting with a digit) was saved,
  the factory one shown and the catalog showed the saved one. Now the rule is `fontSchema` in
  `packages/core/src/theme.ts`, the stylesheet writes a typeface only if it passes, and
  `isFontFamilyList` was deleted. `theme-css.test.ts` ties them: for each listed typeface, "the current
  version accepts it" equals "the sheet writes it". The expression has no flags (the frozen copy does
  not store them), so it cannot say "letter" with `\p{L}`: it allows ASCII letters and digits plus any
  non-ASCII character. Known limit: a non-letter non-ASCII symbol passes although the browser may reject
  it as a name. Another typeface is shown and nothing is lost.
- **A CSS keyword is not a typeface** (the team, 25-Nov-2026). An unquoted family exactly equal
  (case-insensitively) to `inherit`, `initial`, `unset`, `revert`, `revert-layer` or `default` is
  rejected, alone or in a list: the sheet would write it and the browser would not treat it as a family.
  Quoted it is valid (`"inherit"` is a name), as part of a multi-word name (`Default Sans`) or of
  another word (`inherited`). Conversion 1 to 2 drops it and names it in the warning, like the rest.
  Assumed: browsers apply a multi-word unquoted family even if one word is a keyword (`Default Sans`).
  Not checked in a browser; if it fails, another typeface is shown, without warning, and nothing is
  lost.
- **Version 2's own color.** `oklch()` requires well-formed numbers (`62`, `0.19`, `.5`) separated only
  by what CSS treats as whitespace. Version 1's expression accepted `oklch(. . .)`, `oklch(1..2 0 0)`
  and no-break spaces; it is unchanged under another name (`colorV1Schema`), being already in main.
  `colorSchema` is version 2's, used by the sheet. Every color 2 accepts, 1 accepted.
- **Conversion 1 to 2 drops what 2 rejects.** Otherwise a version 1 theme with such a typeface or color
  gave `upgrade_failed` and the whole factory theme showed. The conversion filters its differences
  against version 2's shape, token by token, so it cannot produce a document 2 rejects.
  `readStoredTheme` names dropped tokens in `ignored` (`fontSans`, `light.ring`) even if the document
  was valid in its version, and `theme.unreadable` lists them, once per compiled version. The row is
  untouched. Assumed: that token was no longer displayed. True for a malformed `oklch()` and a bare word
  starting with a digit (the browser discarded them). Not true for a typeface main's sheet wrote and the
  browser applied, like `"Letra d'Or"`: it now shows as factory (already the case since this review's
  first fix), stays saved and appears in the warning.
- **One tolerant reader per version.** `readStoredTheme` read everything not current with version 1's
  shape: with a version 3, a version 2 theme would have lost on screen the tokens version 1 lacked. Now
  there is a table with one reader per version, and its type requires one per document version (adding a
  version without a reader does not compile). A version without a reader is not read with another's
  shape: it gives its own error, code `internal` with the version in the message, and the factory theme
  shows.

## Changes

- 2026-11-25: by the team's decision the factory typeface is Outfit, no longer the system one "The
  factory theme is a proposal" states. The code typeface is unchanged. So "A v1 theme looks the same as
  before" (point 3) no longer holds for the typeface: one equal to the version 1 snapshot's shows as
  Outfit. The conversion is unchanged. See ADR 0144.

## Note of 25-Nov-2026

The factory theme is no longer the one in "The factory theme is a proposal": it is Tinta. A chart's grid
now follows `muted`, not `border`. "A v1 theme looks the same as before" holds for what the theme
changed; what equals the version 1 snapshot shows as today's factory theme. See [ADR
0149](0149-tinta-factory-theme.md).

## Note of 26-Nov-2026

The base components live in `@mixto/ui`, with their own live catalog. `h-tab` is still unused. See
[ADR 0161](0161-base-components-and-live-catalog.md).

## Note of 27-Nov-2026

Three new scales in `theme-scales.ts`, without changing the saved document (point 1): `strokeScale` (drawing
strokes, `--mx-stroke-*`), `layoutScale` (layout measures, `--mx-layout-*`) and `cellBreakpointScale`, the
breakpoints of a cell. These, like those of the window (point 7), cannot be variables: `globals.css` repeats
them as `--container-cell-*` and a test compares them. See
[ADR 0186](0186-sparkline-width-and-layout-measures.md).

## Note of 28-Dec-2026

A theme with changes no longer takes today's factory values for the rest: it records which factory theme
it was built on and stays on it until someone accepts the new one. The document is version 5. See [ADR
0276](0276-a-saved-theme-remembers-its-factory-theme.md).
