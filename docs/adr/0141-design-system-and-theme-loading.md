# 0141. Design system: three levels of tokens, theme as differences and cached compilation

Date: 2026-11-25. Status: accepted, reviewed (boundary F2-1). F2 task 24. It touches sensitive paths:
`packages/core/schemas/theme.v2.json` (saved document).

## What was decided

1. **Three levels, and only one is saved.** The primitives (raw colors, sizes and weights) and the scales and
   component measures live in the code (`packages/core/src/theme-scales.ts`). The saved theme has only the
   semantic things a workspace can change: light and dark colors (with the chart palettes, the axes, the grid,
   the notice and the shadow), base radius, spacing unit, density and typefaces. That way a new component token
   does not force a new version of the document.
2. **Theme version 2: only differences.** Everything is optional. `resolveTheme` combines it with the factory
   one. The colors of axes, grid and notice, and the typefaces of titles and charts, follow another token while
   the theme does not change them. A new workspace is seeded without differences.
3. **Conversion 1 to 2.** Version 1 saved the whole theme. The conversion removes what is equal to the **fixed
   snapshot** of the factory theme of version 1 (`defaultThemeTokensV1`) and leaves the rest as a difference.
   Against the snapshot and not against the current factory one: a published conversion has to always give the
   same. A v1 theme looks the same as before. What is assumed: that a value equal to the factory one of then
   was not a choice; if it was, that color comes to follow the factory one and would look different only when
   the factory one changes. Nothing saved is lost: the row is not rewritten on reading it. A token version 2
   does not admit is dropped and warned about (see "Changes from the review").
4. **A token that is extra or wrong is left out, only it.** The schema stays strict (the documents rule does not
   admit objects that discard keys, and saving something like that is rejected). On **showing**,
   `readStoredTheme` keeps what it understands and warns in the log about what it does not. What is read that
   way is not saved over. A document of a newer version, without a version or that is not an object is not
   guessed: the factory one is seen.
5. **Compilation cached by version.** `themeCss` builds the `--mx-*` variables. The row is read on each request,
   and compiling is saved in a process cache whose key is the SHA-256 digest of what is saved: the version of a
   theme is its content. The `theme` table has no version column, and `updated_at` does not change with a direct
   write. Cap: 100 versions; on going over it, the one that has gone longest without being asked for leaves and
   is compiled again. The warning of a theme that is not read whole comes out once per compiled version, not on
   each request.
6. **Loading.** The block still comes out as a `<style>` with a nonce inside the first response (ADR 0008 and
   0058). Each set of colors also holds for `[data-mx-scope="light|dark"]`, which the catalog uses to show both
   modes at once.
7. **Tailwind without scales of its own.** `globals.css` erases those of color, text, weight, radius, shadow,
   curve and breakpoint, and declares those of the theme by their role (`text-body`, `font-strong`,
   `rounded-theme`, `h-control`, `layer-popover`). All spacing (`p-4`) is a multiple of the theme's unit. What
   Tailwind generates without going through the theme (`z-10`, `rounded-full`, `duration-200`, or a value in
   brackets of text, radius, shadow, weight, duration, curve or layer) is rejected by a test that reads the
   code. Widths and layout columns in brackets (`grid-cols-[auto_1fr]`) are still allowed. Breakpoints cannot be
   variables: they are in the scale and repeated in `globals.css`, and a test compares them.
8. **Density and row height.** Density belongs to the theme and chooses the component measures. The results
   table draws only the visible rows and needs the height as a number: it receives it from the server by
   context, together with the theme.
9. **Catalog** at `/w/[slug]/settings/appearance/catalog`, with the `appearance.edit` permission. It is built
   from the same lists as the sheet. Its test takes what must appear from the theme schema and from what
   `theme-scales.ts` exports, not from the lists the catalog walks.
10. **Reduced motion:** with `prefers-reduced-motion: reduce` all durations are worth zero.

## The factory theme is a proposal

The assignment asked to start from the brand and the approved mockup. There is no approved mockup in the repo
(`docs/brand/` has the logos, and the internal log says the visual level is not approved). On 25-Nov-2026 the
orchestrator said to go on this way, while asking the team:

- the app's colors are kept (`primary` `#2563eb` and `#3b82f6`, ADR 0050), with the system typeface and radius
  8; nothing of indigo or new typefaces;
- **all new tokens are a proposal, until the team approves the design:** the sequential and the diverging
  palette (derived from today's blue, red and grays), the chart colors, the shadow, the scales and the
  component and density measures.

If the team brings a mockup, values change: those of the factory theme, the scales and, if a typeface is
needed, its file. Saved themes follow the new values in what they did not override. The snapshot of version 1
is not touched. If the mockup asks for a token that is not in the schema (the customer's brand, for example),
that is a version 3 with its conversion.

## What is assumed, and what happens if it fails

- That nobody depends on a theme seeded before saving the colors of back then. ADR 0050: there are no
  installations outside tests. If there were one with the factory theme from before 0050, it keeps those colors
  as differences (the `v2-default.json` example shows it). Nothing is lost.
- That two different contents do not give the same SHA-256. If it happened, a workspace would see the colors of
  another; no data is lost.
- That the browser uses 16 px per `rem` in the results table: if the person enlarges the text, the row height
  stays in pixels, as before this task.

## For the tasks that follow

- **Task 2 (chart layer):** `chartTheme(tokens, modo)` delivers palettes, axes, grid, notice and typeface
  already resolved. A theme admits `oklch()`, and ECharts needs hexadecimal (ADR 0137).
- **Task 25 (components):** the measures and colors of a new component go in `theme-scales.ts` and in
  `globals.css`. No component uses `p-card` and `h-tab` yet.
- **Task 19:** the second factory theme and palette validation (contrast and color blindness). This task does
  not check that the series of a palette can be told apart.
- **F3 (editor):** save only differences; reject a theme that does not pass the schema or the contrast, with
  the token and the reason; the brand (name, logo, icon) asks for a new version. Density per person, if it is
  done, comes in through an attribute like that of the mode.
- The contrast test measures the factory theme. A saved theme with little contrast today can only be written in
  the database; F3's validation stops it.

## Changes from the review

Reviewed by Fable 5.2, high effort, on 25-Nov-2026.

- **Typefaces are read as a list of families, not by counting quotes.** The sheet let a typeface through if it
  had an even number of each kind of quote. With those of one kind inside those of the other (`fontMono` equal
  to `"'"'`, which the schema admitted) an open string was left that swallowed the rest of the sheet: in the
  browser, the page came out without a background and without any color. Now a typeface holds only if it is a
  comma-separated list of families, each one whole between quotes of a single kind or written as loose words;
  the rest is replaced by the factory one, as before. Inside the quotes the quote of the other kind is not
  admitted: a name like `"Letra d'Or"` falls to the factory one.

Second round, before version 2 enters main and stays fixed. The schema of version 2 and its frozen copy changed
(`packages/core/schemas/theme.v2.json`, which was not in main yet); version 1 and its copy did not change.

- **A single rule for typefaces, in the schema.** Version 2 admitted any text of 1 to 200 characters: a
  typeface the sheet discarded (`Source Sans 3, sans-serif`, with a loose word that starts with a number) was
  saved, the factory one was seen and the catalog showed the saved one. Now the rule is `fontSchema` of
  `packages/core/src/theme.ts`, the sheet writes a typeface only if it passes that schema, and
  `isFontFamilyList` was deleted. `theme-css.test.ts` ties them: for each typeface of the list, "the current
  version admits it" is equal to "the sheet writes it". The expression carries no flags (the frozen copy does
  not save them), so it cannot say "letter" with `\p{L}`: it says ASCII letters and numbers plus any character
  that is not ASCII. Known limit: a non-ASCII sign that is not a letter passes the rule although the browser may
  not take it as a name. Another typeface is seen and nothing is lost.
- **A CSS keyword is not a typeface** (the team, 25-Nov-2026). An unquoted family that is, whole, `inherit`,
  `initial`, `unset`, `revert`, `revert-layer` or `default` is not admitted, alone or as an element of the
  list, without telling upper from lower case: the sheet would write it and the browser does not take it as a
  family. Between quotes it does hold (`"inherit"` is a name), and also as part of a name of several words
  (`Default Sans`) or of another word (`inherited`). Conversion 1 to 2 drops it and names it in the warning,
  like the rest. What is assumed: that the browser applies a family of several unquoted words even if one is a
  keyword (`Default Sans`). It was not checked in a browser; if it fails, another typeface is seen, without a
  warning, and nothing is lost.
- **Version 2's own color.** `oklch()` asks for well-formed numbers (`62`, `0.19`, `.5`) and between them only
  what CSS takes as a space. The version 1 expression admitted `oklch(. . .)`, `oklch(1..2 0 0)` and the
  no-break space; it stays the same, with another name (`colorV1Schema`), because it is already in main.
  `colorSchema` is that of 2 and is the one the sheet uses. Every color 2 admits, 1 admitted.
- **Conversion 1 to 2 drops what 2 does not admit.** Without this, a version 1 theme with a typeface or a color
  like that gave `upgrade_failed` and the whole factory one was seen. The conversion filters its differences
  against the shape of version 2, token by token, so that it cannot give a document 2 rejects.
  `readStoredTheme` names what was dropped in `ignored` (`fontSans`, `light.ring`) even if the document was
  valid in its version, and the `theme.unreadable` warning comes out with those names, once per compiled
  version. The row is not touched. What is assumed: that that token was no longer seen. It holds for a
  badly formed `oklch()` and for a loose word that starts with a number (the browser discarded them). It does
  not hold for a typeface the sheet of main wrote and the browser applied, like `"Letra d'Or"`: that one comes
  to be seen with the factory one (it already happened since the first fix of this review), stays saved and
  comes out in the warning.
- **One tolerant reader per version.** `readStoredTheme` read with the shape of version 1 everything that was
  not the current version: with a version 3, a theme of 2 would have lost on screen the tokens 1 did not have.
  Now there is a table with one reader per version, and its type demands one for each version of the document
  (adding a version without a reader does not compile). A version without a reader is not read with the shape
  of another: it gives an error of its own, with code `internal` and the version in the message, and the
  factory one is seen.

## Changes

- 2026-11-25: the factory typeface is Outfit, by the team's decision, and stops being the system one that "The
  factory theme is a proposal" says. The code one does not change. With this, "A v1 theme looks the same as
  before" (point 3) no longer holds for the typeface: the one equal to that of the version 1 snapshot is seen
  with Outfit. The conversion does not change. See ADR 0144.

## Note of 25-Nov-2026

The factory theme is no longer that of "The factory theme is a proposal": it is Tinta. A chart's grid now
follows `muted`, not `border`. The "a v1 theme looks the same as before" holds for what the theme changed; what
is equal to the version 1 snapshot is seen like today's factory one. See
[ADR 0149](0149-tinta-factory-theme.md).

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

A theme with changes no longer takes in the rest the values of today's factory theme: it saves which one it was
made over and stays on that one until somebody accepts the new one. The document is version 5. See
[ADR 0276](0276-a-saved-theme-remembers-its-factory-theme.md).
